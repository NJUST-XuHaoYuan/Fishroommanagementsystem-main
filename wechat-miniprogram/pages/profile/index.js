const auth = require("../../utils/customer-auth");
const { getNavigationMetrics, returnToParent } = require("../../utils/navigation");
const { refreshServiceContact, copyServiceWechat } = require("../../utils/service-contact");
const profileFields = require("../../utils/profile-fields");

const emptyContact = { serviceWechatId: "", serviceName: "", personalService: false };
const emptyProfile = {
  ...emptyContact,
  customer: null, memberNo: "", profile: null, profileDraft: null,
  profileError: "", profileNotice: "", error: "", savingProfile: false
};

Page({
  data: { ...emptyProfile, profileFields, checking: true, copyingServiceWechat: false, copyingMembershipCode: false, focusField: false, activeIndex: 0, activeField: profileFields[0] },
  onLoad() {
    this.updateNavigation();
    wx.hideShareMenu?.();
  },
  onResize() { this.updateNavigation(); },
  updateNavigation() { this.setData({ header: getNavigationMetrics(44) }); },
  onShow() {
    this.hidden = false;
    return this.refreshAccount();
  },
  onHide() {
    this.hidden = true;
    this._contactRequest = null;
    this.read = null;
    // Hide the old record until the session and binding have been checked again.
    this.setData({ ...emptyContact, checking: true });
  },
  onUnload() {
    this.unloaded = true;
    this._contactRequest = null;
    this.read = null;
  },
  async onPullDownRefresh() {
    try {
      if (!this.data.profileDraft || this.data.error) await this.refreshAccount();
    } finally { wx.stopPullDownRefresh(); }
  },
  onBackTap() {
    if (this.data.savingProfile) return;
    this.confirmDiscard(() => {
      this.guardEdits(false);
      returnToParent("pages/account/index");
    });
  },
  clearProfile(error) {
    this._contactRequest = null;
    this.guardEdits(false);
    this.setData({ ...emptyProfile, checking: false, error });
  },
  async refreshAccount() {
    if (this.read || this.hidden || this.unloaded || this.data.savingProfile) return;
    const read = {};
    this.read = read;
    this._contactRequest = null;
    this.setData({ ...emptyContact, checking: true });
    try {
      const customer = await auth.currentCustomer();
      if (this.read !== read) return;
      if (!customer?.id) return this.clearProfile("请先到会员中心登录");
      const membership = await auth.currentMembership();
      if (this.read !== read) return;
      if (membership?.status !== "active") return this.clearProfile("请先到会员中心完成会员关联");
      const memberNo = /^MF\d{8}$/.test(membership.memberNo) ? membership.memberNo : "";
      const sameOwner = customer.id === this.data.customer?.id && memberNo === this.data.memberNo;
      if (!sameOwner && this.data.customer) {
        this.guardEdits(false);
        this.setData(emptyProfile);
      }
      const profile = await auth.currentProfile();
      if (this.read !== read) return;
      const editing = sameOwner && this.data.profileDraft;
      const keep = editing && this.data.profile?.revision === profile.revision;
      if (!keep) this.guardEdits(false);
      this.setData({
        ...emptyProfile, customer: { id: customer.id }, memberNo, profile, checking: false,
        profileDraft: keep ? this.data.profileDraft : null,
        profileNotice: editing && !keep ? "档案已更新，请核对最新资料后再修改。" : ""
      });
      refreshServiceContact(this);
    } catch (error) {
      if (this.read !== read) return;
      if (error.status === 401) return this.clearProfile("登录已过期，请重新登录");
      if (error.status === 403) return this.clearProfile("请到会员中心核对会员关联");
      this.setData({ checking: false, error: error.message || "暂时无法读取个人资料" });
    } finally {
      if (this.read === read) this.read = null;
    }
  },
  onCopyServiceAccount: copyServiceWechat,
  onCopyMemberNo() {
    const { customer, memberNo, checking, error, copyingMembershipCode } = this.data;
    if (!customer || !memberNo || checking || error || copyingMembershipCode || this.unloaded) return;
    this.setData({ copyingMembershipCode: true });
    wx.setClipboardData({
      data: memberNo,
      success() { wx.showToast({ title: "已复制会员编号", icon: "none", duration: 2200 }); },
      fail() { wx.showToast({ title: "复制失败，可长按编号复制", icon: "none", duration: 2500 }); },
      complete: () => { if (!this.unloaded) this.setData({ copyingMembershipCode: false }); }
    });
  },
  onProfileAction() {
    if (this.data.profileDraft) return this.onCancelProfile();
    this.onEditProfile();
  },
  onEditProfile() {
    const { customer, profile, profileDraft, checking, savingProfile } = this.data;
    if (this.data.error || !customer || !profile || profileDraft || checking || savingProfile) return;
    const { name, wechat, phone, address } = profile;
    this.setData({
      profileDraft: { name, wechat, phone, address }, activeIndex: 0, activeField: profileFields[0],
      focusField: false, profileError: "", profileNotice: ""
    });
  },
  onSelectField(event) {
    const { profileDraft, savingProfile, checking, error } = this.data;
    if (!profileDraft || savingProfile || checking || error) return;
    const index = profileFields.findIndex(field => field.key === event.currentTarget.dataset.key);
    if (index < 0) return;
    this.setData({ activeIndex: index, activeField: profileFields[index], focusField: true });
  },
  onFieldBlur() {
    if (this.data.focusField) this.setData({ focusField: false });
  },
  onProfileInput(event) {
    const key = event.currentTarget.dataset.key;
    if (this.data.error || this.data.checking || !this.data.profileDraft || this.data.savingProfile || !profileFields.some(field => field.key === key)) return;
    this.setData({ ["profileDraft." + key]: event.detail.value, profileError: "" });
    const { profileDraft, profile } = this.data;
    this.guardEdits(profileFields.some(field => profileDraft[field.key] !== profile[field.key]));
  },
  guardEdits(dirty) {
    if (dirty === Boolean(this.guardingEdits)) return;
    this.guardingEdits = dirty;
    if (dirty) wx.enableAlertBeforeUnload?.({ message: "本次修改还没有保存，确认离开？" });
    else wx.disableAlertBeforeUnload?.();
  },
  confirmDiscard(proceed) {
    if (!this.guardingEdits) return proceed();
    wx.showModal({
      title: "放弃修改？", content: "本次修改还没有保存。", cancelText: "继续编辑", confirmText: "放弃修改",
      confirmColor: "#173665", success: result => { if (result.confirm) proceed(); }
    });
  },
  onCancelProfile() {
    if (this.data.savingProfile) return;
    this.confirmDiscard(() => {
      this.guardEdits(false);
      this.setData({ profileDraft: null, profileError: "" });
    });
  },
  async onProfileSubmit(event) {
    const { customer, profile, profileDraft, savingProfile, checking } = this.data;
    if (this.data.error || !customer || !profile || !profileDraft || savingProfile || checking) return;
    const values = event.detail.value;
    const changes = {};
    for (const { key, label, limit } of profileFields) {
      const raw = typeof values[key] === "string" ? values[key] : profileDraft[key];
      if (raw === profile[key]) continue;
      const value = raw.replace(/[\r\n]+/g, " ").trim();
      if (key === "name" && !value) return this.setData({ profileError: "请填写用户名" });
      if (Array.from(value).length > limit) return this.setData({ profileError: label + "不能超过 " + limit + " 个字符" });
      if (value !== profile[key]) changes[key] = value;
    }
    if (!Object.keys(changes).length) return this.setData({ profileError: "资料没有变化" });
    this.setData({ savingProfile: true, profileError: "" });
    try {
      const saved = await auth.updateProfile(profile.revision, changes);
      if (this.unloaded || this.data.checking) return;
      this.guardEdits(false);
      this.setData({ profile: saved, profileDraft: null });
      wx.showToast({ title: "资料已更新", icon: "success", duration: 1800 });
    } catch (error) {
      if (this.unloaded || this.data.checking) return;
      if (error.status === 401) return this.clearProfile("登录已过期，请重新登录");
      if (error.status === 403 || error.status === 409) {
        this.clearProfile("");
        await this.refreshAccount();
        if (!this.unloaded && this.data.profile) this.setData({ profileNotice: "档案或会员关联已变更，本次未保存。请核对最新资料。" });
      } else this.setData({ profileError: error.message || "未能保存，请重试" });
    } finally {
      if (!this.unloaded && this.data.savingProfile) {
        this.setData({ savingProfile: false });
        if (this.data.checking && !this.hidden) await this.refreshAccount();
      }
    }
  }
});
