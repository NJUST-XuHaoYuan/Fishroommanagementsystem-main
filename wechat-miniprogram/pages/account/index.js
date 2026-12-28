const auth = require("../../utils/customer-auth");
const { showCustomerTools, serviceWechatId } = require("../../utils/config");
const { refreshServiceContact, clearServiceContact, copyServiceWechat } = require("../../utils/service-contact");
const { returnToParent } = require("../../utils/navigation");

const profileFields = [
  { key: "name", label: "用户名", limit: 60, hint: "填写用户名" },
  { key: "wechat", label: "微信号", limit: 64, hint: "填写微信号（选填）" },
  { key: "phone", label: "联系电话", limit: 32, hint: "填写联系电话（选填）" },
  { key: "address", label: "地址", limit: 300, hint: "填写详细地址（选填）" }
];
const emptyProfile = { profile: null, profileDraft: null, profileError: "", profileNotice: "", savingProfile: false };
const applicationLabels = { name: "昵称", wechat: "微信号", phone: "手机号", address: "收货地址" };

function emptyApplication() {
  return {
    applicationDraft: { name: "", wechat: "", phone: "", address: "" },
    applicationAccepted: false, applicationError: "", applicationInvalid: ""
  };
}

function validMobile(value) {
  if (!/^\+?[0-9 ()-]+$/.test(value)) return false;
  const phone = value.replace(/[ ()-]/g, "");
  return /^(?:\+86|0086)?1[3-9]\d{9}$/.test(phone) || /^\+(?!86)[1-9]\d{6,14}$/.test(phone);
}

function pointsEntryTitle({ kind, orderNo }) {
  if (kind === "gift") return "赠送积分";
  if (kind === "redeem") return "积分兑换";
  if (kind === "return") return "兑换取消退回";
  if (orderNo) return `订单 ${orderNo}`;
  return kind === "order" ? "订单积分" : "积分调整";
}

function storedBalanceText(fen) {
  // Zero is a real balance. Missing or invalid data must never become ¥0.00.
  if (!Number.isSafeInteger(fen) || fen < 0) return "";
  const digits = String(fen).padStart(3, "0");
  const yuan = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `¥${yuan}.${digits.slice(-2)}`;
}

function displayMembership(membership) {
  if (!membership) return null;
  const { storedValue, ...details } = membership;
  if (membership.status !== "active") return { ...details, storedBalanceText: "" };
  const memberNo = typeof membership.memberNo === "string" && /^MF[0-9]{8}$/.test(membership.memberNo) ? membership.memberNo : "";
  const entries = (membership.entries || []).map((entry, index) => {
    const timestamp = new Date(entry.createdAt).getTime();
    const date = Number.isFinite(timestamp) ? new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) : "";
    const reason = ["gift", "redeem", "return"].includes(entry.kind) && typeof entry.reason === "string" ? entry.reason.trim() : "";
    return { title: pointsEntryTitle(entry), reason, points: entry.points, date, key: `${entry.orderNo}-${entry.createdAt}-${index}` };
  });
  return { ...details, memberNo, entries, storedBalanceText: storedBalanceText(storedValue?.balanceFen) };
}

function copyMembershipCode(page, value, label) {
  if (!value || !page.data.customer || page.data.checking || page.data.copyingMembershipCode) return;
  page.setData({ copyingMembershipCode: true });
  wx.setClipboardData({
    data: value,
    success() { wx.showToast({ title: "已复制" + label, icon: "none", duration: 2200, mask: false }); },
    fail() { wx.showToast({ title: "复制失败，可长按编号复制", icon: "none", duration: 2500, mask: false }); },
    complete: () => page.setData({ copyingMembershipCode: false })
  });
}

Page({
  data: {
    profileFields, ...emptyProfile,
    showCustomerTools, serviceWechatId, serviceName: "", personalService: false, copyingServiceWechat: false,
    customer: null, membership: null,
    checking: true, busy: false, applying: false, accepted: false, error: "",
    membershipError: "", ...emptyApplication(), copyingMembershipCode: false
  },
  onShow() { this._contactHidden = false; this.refreshAccount(); },
  async onPullDownRefresh() {
    try {
      if (this.data.customer && !this.data.profileDraft) await this.refreshAccount();
    } finally { wx.stopPullDownRefresh(); }
  },
  onHide() { this._contactHidden = true; clearServiceContact(this); },
  onUnload() { this._contactHidden = true; this._contactRequest = null; },
  onBackTap() {
    if (this.data.savingProfile) return;
    this.confirmDiscard(() => returnToParent("pages/catalog/index"));
  },
  async refreshAccount() {
    if (this.refreshingAccount || this.data.busy || this.data.applying || this.data.savingProfile || this.refreshingConflict) {
      if (this.data.customer) refreshServiceContact(this);
      return;
    }
    this.refreshingAccount = true;
    this.setData({ checking: true, error: "", membershipError: "" });
    try {
      const customer = await auth.currentCustomer();
      if (customer) {
        if (this.data.customer && this.data.customer.id !== customer.id) this.clearAccount();
        this.setData({ customer });
        await this.refreshMembership();
      } else if (this.data.customer) {
        this.clearAccount();
      }
    } catch (error) {
      this.clearAccount(error.status === 401 ? "登录已过期，请重新登录" : error.message);
    } finally {
      this.refreshingAccount = false;
      this.setData({ checking: false });
    }
  },
  async refreshMembership() {
    // Session or login checks can finish after navigation to another page.
    if (!this._contactHidden) refreshServiceContact(this);
    try {
      const membership = displayMembership(await auth.currentMembership());
      const previous = this.data.profile;
      const draft = this.data.profileDraft;
      const resetApplication = membership && membership.status !== "rejected";
      this.setData({ membership, membershipError: "", ...emptyProfile, ...(resetApplication ? emptyApplication() : {}) });
      if (membership?.status === "active") {
        try {
          const profile = await auth.currentProfile();
          // 微信切回前台时先复核绑定，档案未变化才恢复未提交的输入。
          const restore = draft && previous?.revision === profile.revision;
          this.setData({
            profile, profileDraft: restore ? draft : null,
            profileNotice: draft && !restore ? "资料已更新，请核对后重新修改。" : ""
          });
        } catch (error) {
          if (error.status === 401) throw error;
          // A binding can change between the membership and profile reads.
          if (error.status === 403 || error.status === 409) this.setData({ "membership.storedBalanceText": "" });
          this.setData({ profileError: error.message || "暂时无法读取个人资料" });
        }
      }
    } catch (error) {
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else this.setData({ ...emptyProfile, membership: null, membershipError: error.message });
    }
  },
  clearAccount(error = "") {
    this._contactRequest = null;
    this.setData({
      serviceWechatId, serviceName: "", personalService: false,
      ...emptyProfile, customer: null, membership: null, accepted: false, error, membershipError: "",
      ...emptyApplication()
    });
  },
  onEditProfile() {
    const { customer, membership, profile, profileDraft, busy, checking, savingProfile } = this.data;
    if (!customer || membership?.status !== "active" || !profile || profileDraft || busy || checking || savingProfile) return;
    const { name, wechat, phone, address } = profile;
    this.setData({ profileDraft: { name, wechat, phone, address }, profileError: "", profileNotice: "" });
  },
  onProfileInput(event) {
    const key = event.currentTarget.dataset.key;
    if (!this.data.profileDraft || this.data.savingProfile || !profileFields.some(field => field.key === key)) return;
    this.setData({ ["profileDraft." + key]: event.detail.value, profileError: "" });
  },
  confirmDiscard(proceed) {
    const { profile, profileDraft } = this.data;
    if (!profileDraft || !profileFields.some(({ key }) => profileDraft[key] !== profile[key])) return proceed();
    wx.showModal({
      title: "放弃修改？", content: "本次修改还没有保存。", cancelText: "继续编辑", confirmText: "放弃修改",
      confirmColor: "#93483f", success: result => { if (result.confirm) proceed(); }
    });
  },
  onCancelProfile() {
    if (this.data.savingProfile) return;
    this.confirmDiscard(() => this.setData({ profileDraft: null, profileError: "" }));
  },
  async onProfileSubmit(event) {
    const { customer, membership, profile, profileDraft, savingProfile, busy, checking } = this.data;
    if (!customer || membership?.status !== "active" || !profile || !profileDraft || savingProfile || busy || checking) return;
    const values = event.detail.value;
    const changes = {};
    for (const { key, label, limit } of profileFields) {
      const raw = typeof values[key] === "string" ? values[key] : profileDraft[key];
      if (raw === profile[key]) continue;
      const value = (key === "address" ? raw.replace(/[\r\n]+/g, " ") : raw).trim();
      if (key === "name" && !value) return this.setData({ profileError: "请填写用户名" });
      if (Array.from(value).length > limit) return this.setData({ profileError: label + "不能超过 " + limit + " 个字符" });
      if (value !== profile[key]) changes[key] = value;
    }
    if (!Object.keys(changes).length) return this.setData({ profileError: "资料没有变化" });
    this.setData({ savingProfile: true, profileError: "" });
    try {
      const saved = await auth.updateProfile(profile.revision, changes);
      this.setData({ ...emptyProfile, profile: saved });
      wx.showToast({ title: "资料已更新", icon: "success", duration: 1800 });
    } catch (error) {
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else if (error.status === 403 || error.status === 409) {
        this.refreshingConflict = true;
        this.setData({ ...emptyProfile, checking: true });
        await this.refreshMembership();
        this.refreshingConflict = false;
        this.setData({ checking: false, profileNotice: "档案或会员关联已变更，本次未保存。请核对最新资料。" });
      } else this.setData({ profileError: error.message || "未能保存，请重试" });
    } finally {
      this.setData({ savingProfile: false });
    }
  },
  onConsentChange(event) { this.setData({ accepted: event.detail.value.includes("privacy") }); },
  onPrivacyTap() { wx.navigateTo({ url: "/pages/privacy/index" }); },
  onPointsShopTap() { this.openMemberPage("points-shop", "积分商城"); },
  onVouchersTap() { this.openMemberPage("vouchers", "我的券包"); },
  openMemberPage(path, title) {
    const { customer, membership, checking, savingProfile } = this.data;
    if (!customer || checking || savingProfile || membership?.status !== "active" || this.openingShop) return;
    this.openingShop = true;
    wx.navigateTo({
      url: "/pages/" + path + "/index",
      fail: () => wx.showToast({ title: "暂时无法打开" + title, icon: "none" }),
      complete: () => { this.openingShop = false; }
    });
  },
  onCopyServiceAccount: copyServiceWechat,
  onCopyMemberNo() {
    const { membership } = this.data;
    if (membership?.status === "active") copyMembershipCode(this, membership.memberNo, "会员编号");
  },
  onCopyMembershipReference() {
    const { membership } = this.data;
    if (membership?.status === "pending") copyMembershipCode(this, membership.reference, "申请编号");
  },
  async onLoginTap() {
    if (this.data.busy || this.data.checking) return;
    this.setData({ busy: true, error: "" });
    try {
      this.setData({ customer: await auth.login(this.data.accepted) });
      await this.refreshMembership();
    }
    catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },
  onApplicationInput(event) {
    const key = event.currentTarget.dataset.key;
    const { value } = event.detail;
    const { customer, membership, applying, busy, checking } = this.data;
    if (!customer || applying || busy || checking || (membership && membership.status !== "rejected")) return;
    if (typeof value !== "string" || !profileFields.some(field => field.key === key)) return;
    this.setData({ ["applicationDraft." + key]: value, applicationError: "", applicationInvalid: "" });
  },
  onApplicationConsentChange(event) { this.setData({ applicationAccepted: event.detail.value.includes("membership-privacy") }); },
  async onApplySubmit(event) {
    const { customer, membership, membershipError, checking, busy, applying, applicationAccepted, applicationDraft } = this.data;
    if (!customer || membershipError || checking || busy || applying || (membership && membership.status !== "rejected")) return;
    const invalid = (key, message) => this.setData({ applicationInvalid: key, applicationError: message });
    if (!applicationAccepted) return invalid("", "请先阅读并同意会员登记隐私说明");
    const fields = {};
    for (const { key, limit } of profileFields) {
      const input = event.detail.value[key];
      const raw = typeof input === "string" ? input : applicationDraft[key];
      const value = (key === "address" ? raw.replace(/[\r\n]+/g, " ") : raw).trim();
      if (!value) return invalid(key, "请填写" + applicationLabels[key]);
      if (Array.from(value).length > limit) return invalid(key, applicationLabels[key] + "不能超过 " + limit + " 个字符");
      if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return invalid(key, applicationLabels[key] + "含有不支持的字符");
      if (key === "wechat" && !/^[A-Za-z0-9_-]+$/.test(value)) return invalid(key, "微信号只能包含字母、数字、下划线和短横线");
      if (key === "wechat" && !/[A-Za-z0-9]/.test(value)) return invalid(key, "微信号需包含字母或数字");
      if (key === "phone" && !validMobile(value)) return invalid(key, "请填写有效的手机号，境外号码请加国际区号（如 +65）");
      fields[key] = value;
    }
    this.setData({ applying: true, applicationDraft: fields, applicationError: "", applicationInvalid: "" });
    try {
      const result = await auth.applyForMembership(fields, applicationAccepted);
      this.setData({ membership: displayMembership(result), ...emptyApplication() });
      if (result?.status === "active") return await this.refreshMembership();
    } catch (error) {
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else {
        this.setData({ applicationError: error.message });
        if (error.status === 409) await this.refreshMembership();
      }
    } finally {
      this.setData({ applying: false });
    }
  },
});
