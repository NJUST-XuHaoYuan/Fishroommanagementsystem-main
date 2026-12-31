const auth = require("../../utils/customer-auth");
const { showCustomerTools, serviceWechatId } = require("../../utils/config");
const { refreshServiceContact, clearServiceContact, copyServiceWechat } = require("../../utils/service-contact");
const { returnToParent, hasNativeBack } = require("../../utils/navigation");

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

const rewards = [1, 2, 4, 8, 16, 32];
const formatPoints = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
function checkInDisplay(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value.day) || !/^[a-f0-9]{64}$/.test(value.bindingKey)
    || !Number.isInteger(value.resetAfterMs) || value.resetAfterMs < 1 || value.resetAfterMs > 86400000
    || !Number.isSafeInteger(value.days) || value.days < 0 || typeof value.claimed !== "boolean"
    || typeof value.limited !== "boolean" || (value.claimed && (!value.days || value.limited))
    || !(value.limited ? value.reward === 0 : rewards.includes(value.reward)) || !rewards.includes(value.tomorrow)) return null;
  const { claimed, limited, days, reward, tomorrow } = value;
  const hint = limited ? "同一微信每天限签一次"
    : claimed ? (days >= rewards.length ? "明天仍可领 " : "明天可领 ") + tomorrow + " 分"
      : days ? "已连签 " + days + " 天" : "签到规则";
  return {
    claimed, limited, days, reward, tomorrow, hint,
    steps: rewards.map((amount, i) => ({
      amount, done: i < days, current: !limited && amount === reward,
      label: i === 5 ? "第6天起" : "第" + (i + 1) + "天"
    }))
  };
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
  // Old servers still return entries. Only the standalone record page displays those.
  const { storedValue, entries, checkIn, ...details } = membership;
  if (membership.status !== "active") return { ...details, storedBalanceText: "" };
  const memberNo = typeof membership.memberNo === "string" && /^MF[0-9]{8}$/.test(membership.memberNo) ? membership.memberNo : "";
  return { ...details, memberNo, checkIn: checkInDisplay(checkIn),
    pointsText: Number.isSafeInteger(details.points) && details.points >= 0 ? formatPoints(details.points) : "—",
    storedBalanceText: storedBalanceText(storedValue?.balanceFen) };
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
    profileFields, ...emptyProfile, profileOpen: false,
    showCustomerTools, serviceWechatId, serviceName: "", personalService: false, copyingServiceWechat: false,
    customer: null, membership: null,
    checking: true, checkingIn: false, checkInOpen: false, checkInError: "", busy: false, applying: false, accepted: false, error: "",
    membershipError: "", ...emptyApplication(), copyingMembershipCode: false
  },
  onLoad() { this.setData({ nativeBack: hasNativeBack("pages/catalog/index") }); },
  onShow() { this._contactHidden = false; this.refreshAccount(); },
  async onPullDownRefresh() {
    try {
      if (this.data.customer && !this.data.profileDraft && !this.data.checkInOpen) await this.refreshAccount();
    } finally { wx.stopPullDownRefresh(); }
  },
  onHide() { this._contactHidden = true; this.stopCheckIn(); clearServiceContact(this); },
  onUnload() { this._contactHidden = true; this.stopCheckIn(); this._contactRequest = null; },
  onBackTap() {
    if (this.data.checkInOpen) return this.onCloseCheckIn();
    if (this.data.savingProfile) return;
    this.confirmDiscard(() => returnToParent("pages/catalog/index"));
  },
  async refreshAccount() {
    if (this.refreshingAccount || this._activityRequest || this.data.busy || this.data.applying || this.data.savingProfile || this.refreshingConflict) {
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
      const result = await auth.currentMembership();
      const membership = displayMembership(result);
      this.stopCheckIn();
      const previous = this.data.profile;
      const draft = this.data.profileDraft;
      const profileOpen = this.data.profileOpen && membership?.status === "active" &&
        membership.memberNo === this.data.membership?.memberNo;
      const resetApplication = membership && membership.status !== "rejected";
      this.setData({ membership, membershipError: "", checkingIn: false, checkInError: "", ...emptyProfile, profileOpen,
        ...(resetApplication ? emptyApplication() : {}) });
      if (membership?.status === "active") {
        if (membership.checkIn) this.watchCheckIn(result.checkIn);
        try {
          const profile = await auth.currentProfile();
          // 微信切回前台时先复核绑定，档案未变化才恢复未提交的输入。
          const restore = profileOpen && draft && previous?.revision === profile.revision;
          this.setData({
            profile, profileDraft: restore ? draft : null,
            profileNotice: draft && !restore ? "资料已更新，请核对后重新修改。" : ""
          });
        } catch (error) {
          if (error.status === 401) throw error;
          // A binding can change between the membership and profile reads.
          if (error.status === 403 || error.status === 409) {
            this.stopCheckIn();
            this.setData({ "membership.storedBalanceText": "", "membership.checkIn": null });
          }
          this.setData({ profileError: error.message || "暂时无法读取个人资料" });
        }
      }
    } catch (error) {
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else {
        this.stopCheckIn();
        this.setData({ ...emptyProfile, profileOpen: false, membership: null, membershipError: error.message });
      }
    }
  },
  clearAccount(error = "") {
    this._contactRequest = null;
    this.stopCheckIn();
    this.setData({
      serviceWechatId, serviceName: "", personalService: false,
      ...emptyProfile, profileOpen: false, customer: null, membership: null, accepted: false, error, membershipError: "",
      checkingIn: false, checkInError: "",
      ...emptyApplication()
    });
  },
  onProfileTap() {
    const { customer, membership, profileOpen, profile, checking, checkingIn, savingProfile } = this.data;
    if (!customer || membership?.status !== "active" || checking || checkingIn || savingProfile) return;
    if (!profileOpen) return this.setData({ profileOpen: true });
    this.confirmDiscard(() => this.setData({
      profileOpen: false, profileDraft: null, profileNotice: "", ...(profile ? { profileError: "" } : {})
    }));
  },
  onEditProfile() {
    const { customer, membership, profile, profileDraft, busy, checking, savingProfile } = this.data;
    if (!customer || membership?.status !== "active" || !profile || profileDraft || busy || checking || savingProfile) return;
    const { name, wechat, phone, address } = profile;
    this.setData({ profileOpen: true, profileDraft: { name, wechat, phone, address }, profileError: "", profileNotice: "" });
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
    if (!customer || membership?.status !== "active" || !profile || !profileDraft || savingProfile || busy || checking || this._activityRequest) return;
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
  onFishAnalysisTap() { this.openMemberPage("fish-analysis", "鱼病分析"); },
  onHistoryTap() { this.openMemberPage("points-history", "积分记录"); },
  onOpenCheckIn() {
    const { customer, membership, checking, checkingIn, checkInError, savingProfile, busy } = this.data;
    if (!customer || membership?.status !== "active" || !membership.checkIn || membership.checkIn.limited
      || !this._daily || this._contactHidden || checking || checkingIn || checkInError || savingProfile || busy) return;
    this.setData({ checkInOpen: true });
  },
  onCloseCheckIn() {
    if (this.data.checkInOpen) this.setData({ checkInOpen: false });
  },
  stopCheckIn() {
    this.onCloseCheckIn();
    if (this._midnight) clearTimeout(this._midnight);
    this._midnight = this._daily = this._activityRequest = null;
  },
  watchCheckIn(status) {
    if (this._contactHidden) return;
    if (this._midnight) clearTimeout(this._midnight);
    this._daily = status;
    // Use the server's time until midnight. Never send a write from a timer.
    this._midnight = setTimeout(() => this.syncCheckIn(false), status.resetAfterMs + 250);
  },
  onCheckInTap() { return this.syncCheckIn(!this.data.checkInError); },
  async syncCheckIn(submit) {
    const { membership, customer, savingProfile, checking, busy } = this.data;
    const daily = this._daily;
    if (!daily || this._contactHidden || this._activityRequest || !customer || membership?.status !== "active") return;
    if (savingProfile || checking || busy) {
      if (!submit) this._midnight = setTimeout(() => this.syncCheckIn(false), 2000);
      return;
    }
    if (submit && (daily.claimed || daily.limited)) return;
    const request = this._activityRequest = {};
    const alive = () => this._activityRequest === request && !this._contactHidden;
    const update = result => {
      const next = checkInDisplay(result?.checkIn);
      if (!next || !Number.isSafeInteger(result.points) || result.points < 0) throw new Error("未能核实签到状态");
      if (result.checkIn.bindingKey !== daily.bindingKey) throw Object.assign(new Error("会员关联已变化"), { status: 409 });
      this.watchCheckIn(result.checkIn);
      this.setData({ "membership.checkIn": next, "membership.points": result.points,
        "membership.pointsText": formatPoints(result.points), checkInError: "" });
    };
    // Close the reward sheet on an explicit claim or a server-day refresh.
    this.setData({ checkingIn: true, checkInOpen: false, checkInError: "" });
    try {
      if (submit) {
        try {
          const result = await auth.checkIn(daily);
          if (!alive()) return;
          if (![0, ...rewards].includes(result.credited) ||
              (result.checkIn?.day === daily.day && (!result.checkIn.claimed && !result.checkIn.limited ||
                (result.credited && (result.credited !== daily.reward || result.credited !== result.checkIn.reward))))) {
            throw new Error("未能确认签到结果");
          }
          update(result);
          wx.showToast({ title: result.credited ? "签到成功，获得 " + result.credited + " 积分" : "今天已签到", icon: "none" });
          return;
        } catch (error) {
          if (!alive() || error.status === 401 || error.status === 403) throw error;
          // A timeout may have happened after COMMIT. Reconcile with a read first.
        }
      }
      const result = await auth.currentMembership();
      if (!alive()) return;
      if (result?.status !== "active") throw Object.assign(new Error("会员关联已变化"), { status: 403 });
      update(result);
      if (submit) {
        const status = result.checkIn;
        const title = status.day !== daily.day ? "日期已更新，请重新签到"
          : status.claimed || status.limited ? "已确认今天签到成功" : "还未签到成功，请重试";
        wx.showToast({ title, icon: "none" });
      }
    } catch (error) {
      if (!alive()) return;
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else if (error.status === 403 || error.status === 409) {
        this.stopCheckIn();
        this.setData({ checkingIn: false, membership: null, ...emptyProfile, profileOpen: false });
        await this.refreshAccount();
      } else this.setData({ checkInError: "暂时无法确认签到状态" });
    } finally {
      if (alive()) {
        this._activityRequest = null;
        this.setData({ checkingIn: false });
      }
    }
  },
  onPointsShopTap() { this.openMemberPage("points-shop", "积分商城"); },
  onVouchersTap() { this.openMemberPage("vouchers", "我的券包"); },
  openMemberPage(path, title) {
    const { customer, membership, checking, savingProfile } = this.data;
    if (!customer || checking || savingProfile || this._activityRequest || membership?.status !== "active" || this.openingShop) return;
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
