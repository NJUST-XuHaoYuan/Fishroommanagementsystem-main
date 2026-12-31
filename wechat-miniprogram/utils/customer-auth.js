const { buildUrl, getApiBaseUrl } = require("./api");

const PRIVACY_VERSION = "2026-09-09";
const MEMBERSHIP_PRIVACY_VERSION = "2026-12-22";
let memorySession = null;
let memorySessionKey = "";
let loginPending = null;
let shopSession = null;
let walletSession = null;
const storageKey = () => `marineforest.customer.v1:${getApiBaseUrl()}`;

function clearSession() {
  memorySession = null;
  memorySessionKey = "";
  shopSession = walletSession = null;
  try { wx.removeStorageSync(storageKey()); } catch (_) {}
}

function savedSession() {
  let value = memorySessionKey === storageKey() ? memorySession : null;
  if (!value) {
    try { value = wx.getStorageSync(storageKey()); } catch (_) {}
  }
  if (!value || !/^mfs_[A-Za-z0-9_-]{43}$/.test(value.token || "")
    || !value.customer || typeof value.customer.id !== "string" || Number(value.expiresAt) <= Date.now()
    || !Number.isFinite(Number(value.expiresAt))) {
    clearSession();
    return null;
  }
  return value;
}

function request(path, method = "GET", data, authenticated = false) {
  const session = authenticated ? savedSession() : null;
  const activity = path === "check-in" || path === "points-history";
  const analysis = path === "fish-analysis" || path.startsWith("fish-analysis/");
  const wallet = path === "vouchers" || path === "vouchers/redeem";
  const shop = wallet || path === "points-shop" || path === "points-shop/redeem";
  if (authenticated && !session) return Promise.reject(Object.assign(new Error("请先微信登录"), { status: 401 }));
  return new Promise((resolve, reject) => wx.request({
    url: buildUrl(`/api/mini/${path}`), method, data, timeout: analysis && method === "POST" ? 110000 : 12000,
    header: { "Content-Type": "application/json", Accept: "application/json",
      ...(shop && !wallet ? { "X-Fishroom-Shop": "catalog-v3" } : {}),
      ...(path === "membership" && method === "GET" ? { "X-Fishroom-Membership": "summary-v1" } : {}),
      ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
    success(response) {
      const status = Number(response.statusCode);
      const body = response.data || {};
      // Never show another login's member number or profile after switching accounts.
      if (session && (analysis || activity || shop || ["session", "membership", "profile"].includes(path)) && savedSession()?.token !== session.token) {
        return reject(Object.assign(new Error("登录状态已变更，请重新进入会员中心"), { status: 401 }));
      }
      if (status >= 200 && status < 300 && body.ok === true) return resolve(body);
      // A delayed response for the previous login must not sign out a new one.
      if (status === 401 && session && savedSession()?.token === session.token) clearSession();
      if (analysis) {
        const message = typeof body.error === "string" && status !== 401 ? body.error
          : status === 401 ? "请先微信登录" : "鱼病分析暂时无法连接，请稍后重试";
        return reject(Object.assign(new Error(message), { status }));
      }
      if (activity) {
        const message = status >= 400 && status < 500 && status !== 404 && typeof body.error === "string"
          ? body.error : "积分服务暂不可用，请稍后重试";
        return reject(Object.assign(new Error(message), { status }));
      }
      if (shop) {
        const message = typeof body.error === "string" ? body.error : wallet ? "券包暂不可用，请稍后重试" : "积分商城暂不可用，请稍后重试";
        return reject(Object.assign(new Error(message), { status }));
      }
      const unavailable = status === 404 || (path === "config" && status === 401);
      const unavailableMessage = path === "membership" || path === "profile" ? "会员服务暂不可用，请稍后重试" : "账号服务尚未上线，仍可浏览鱼单和咨询客服";
      reject(Object.assign(new Error(unavailable ? unavailableMessage : body.error || "账号服务暂时不可用"), { status }));
    },
    fail() {
      if (session && (activity || analysis) && savedSession()?.token !== session.token) {
        return reject(Object.assign(new Error("登录状态已变更，请重新进入会员中心"), { status: 401 }));
      }
      reject(new Error("网络连接失败，请稍后重试"));
    }
  }));
}

async function login(privacyAccepted) {
  if (!privacyAccepted) throw new Error("请先阅读并同意隐私说明");
  const key = storageKey();
  if (loginPending && loginPending.key === key) return loginPending.promise;
  const pending = { key };
  loginPending = pending;
  function ensureCurrent() {
    if (key !== storageKey() || loginPending !== pending) throw new Error("登录环境已变更，请重新登录");
  }
  pending.promise = (async () => {
    const configuration = await request("config");
    ensureCurrent();
    if (!configuration.loginEnabled) throw new Error("微信登录尚未开通，仍可浏览鱼单和咨询客服");
    if (configuration.privacyVersion !== PRIVACY_VERSION) throw new Error("隐私说明已更新，请更新小程序后登录");
    const code = await new Promise((resolve, reject) => wx.login({
      timeout: 10000,
      success(result) { result.code ? resolve(result.code) : reject(new Error("未获取到微信登录凭证，请重试")); },
      fail() { reject(new Error("微信登录未完成，请重试")); }
    }));
    ensureCurrent();
    const result = await request("login", "POST", { code, privacyVersion: PRIVACY_VERSION });
    ensureCurrent();
    if (!/^mfs_[A-Za-z0-9_-]{43}$/.test(result.token || "") || !result.customer || !result.customer.id
      || !Number.isFinite(Number(result.expiresAt)) || Number(result.expiresAt) <= Date.now()) {
      throw new Error("登录信息无效，请重试");
    }
    const value = { token: result.token, expiresAt: result.expiresAt, customer: result.customer };
    memorySession = value;
    memorySessionKey = key;
    shopSession = walletSession = null;
    try { wx.setStorageSync(key, value); } catch (_) {}
    return result.customer;
  })();
  try { return await pending.promise; } finally {
    if (loginPending === pending) loginPending = null;
  }
}

async function currentCustomer() {
  if (!savedSession()) return null;
  const result = await request("session", "GET", undefined, true);
  return result.customer;
}

// Guests need neither a request nor an automatic login. Never put staff
// contact details in the shared public catalog or in persisted login data.
function currentServiceWechat() {
  const session = savedSession();
  if (!session) return null;
  return request("service-contact", "GET", undefined, true).then(result => {
    if (savedSession()?.token !== session.token) return null;
    const id = typeof result.serviceWechatId === "string" ? result.serviceWechatId.trim() : "";
    const name = typeof result.serviceName === "string" ? result.serviceName : "";
    return {
      serviceWechatId: /^[A-Za-z0-9_.-]{1,64}$/.test(id) && /[A-Za-z0-9]/.test(id) ? id : "",
      serviceName: /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ? "" : name.trim()
    };
  });
}

async function currentMembership() {
  const result = await request("membership", "GET", undefined, true);
  return result.membership;
}

function checkIn({ day, bindingKey }) {
  return request("check-in", "POST", { day, bindingKey }, true);
}

function pointsHistory(direction, cursor) {
  return request("points-history", "GET", { direction, ...(cursor ? { cursor } : {}) }, true);
}

async function currentPointsShop() {
  const scope = shopSession = { token: savedSession()?.token };
  const result = await request("points-shop", "GET", undefined, true);
  scope.bindingKey = result.bindingKey;
  return result;
}

async function currentVouchers() {
  const scope = walletSession = { token: savedSession()?.token };
  const result = await request("vouchers", "GET", undefined, true);
  scope.bindingKey = result.bindingKey;
  return result;
}

function redeemVoucher({ itemId, revision, memberNo, bindingKey, mutationId, voucherAmount }) {
  if (!bindingKey || walletSession?.bindingKey !== bindingKey || walletSession.token !== savedSession()?.token) {
    return Promise.reject(Object.assign(new Error("账号已变更，请重新确认兑换"), { status: 409 }));
  }
  return request("vouchers/redeem", "POST", { itemId, revision, memberNo, bindingKey, mutationId, voucherAmount }, true);
}

function submitShopOrder({ memberNo, bindingKey, mutationId }, detail) {
  if (!bindingKey || shopSession?.bindingKey !== bindingKey || shopSession.token !== savedSession()?.token) {
    return Promise.reject(Object.assign(new Error("账号已变更，请重新确认兑换"), { status: 409 }));
  }
  return request("points-shop/redeem", "POST", { memberNo, bindingKey, mutationId, ...detail }, true);
}

function redeemPoints(order) {
  const { itemId, revision, variantName, quantity } = order;
  return submitShopOrder(order, {
    itemId, revision, ...(variantName !== undefined ? { variantName } : {}),
    ...(quantity !== undefined ? { quantity } : {})
  });
}

function redeemCart(order) {
  return submitShopOrder(order, {
    lines: order.lines.map(({ itemId, revision, variantName, voucherAmount, quantity }) => ({
      itemId, revision, quantity, ...(variantName !== undefined ? { variantName } : {}),
      ...(voucherAmount !== undefined ? { voucherAmount } : {})
    }))
  });
}

function readProfile({ profile }) {
  if (!profile || typeof profile.revision !== "string" || !profile.revision ||
    !["name", "wechat", "phone", "address"].every(key => typeof profile[key] === "string")) {
    throw new Error("暂时无法读取个人资料，请重试");
  }
  const { name, wechat, phone, address, revision } = profile;
  return { name, wechat, phone, address, revision };
}

async function currentProfile() {
  return readProfile(await request("profile", "GET", undefined, true));
}

async function updateProfile(revision, changes) {
  return readProfile(await request("profile", "POST", { revision, changes }, true));
}

async function applyForMembership({ name, wechat, phone, address }, privacyAccepted) {
  if (!privacyAccepted) throw new Error("请先阅读并同意会员登记隐私说明");
  const result = await request("membership", "POST", {
    name, wechat, phone, address, privacyVersion: MEMBERSHIP_PRIVACY_VERSION
  }, true);
  if (!["pending", "active"].includes(result.membership?.status) ||
      (result.membership.status === "pending" && !result.membership.reference)) {
    throw new Error("未能确认申请结果，请重新进入会员中心查看");
  }
  return result.membership;
}

async function endSession(deleteAccount = false) {
  const key = storageKey();
  const session = savedSession();
  if (loginPending?.key === key) loginPending = null;
  try {
    await request(deleteAccount ? "account/delete" : "logout", "POST", undefined, true);
    if (key === storageKey() && session && savedSession()?.token === session.token) clearSession();
  } catch (error) {
    // request() already clears the matching revoked token. The storage
    // slot may now belong to the user's next login.
    if (error.status === 401 && !deleteAccount) return;
    throw error;
  }
}

// Keep session credentials in this module. A chooser returning after a login
// change must not send the previous member's images with the new account.
function captureAnalysisSession() {
  const session = savedSession();
  const key = storageKey();
  return session ? () => storageKey() === key && savedSession()?.token === session.token : null;
}
const analysisOffer = () => request("fish-analysis/offer");
const analysisStatus = (query = {}) => request("fish-analysis", "GET", query, true);
const submitAnalysis = body => request("fish-analysis", "POST", body, true);
const deleteAnalysis = body => request("fish-analysis/delete", "POST", body, true);
module.exports = { captureAnalysisSession, analysisOffer, analysisStatus, submitAnalysis, deleteAnalysis,
  PRIVACY_VERSION, login, currentCustomer, currentServiceWechat, currentMembership, applyForMembership,
  currentProfile, updateProfile, checkIn, pointsHistory, currentPointsShop, redeemPoints, redeemCart, currentVouchers, redeemVoucher, endSession };
