const auth = require("../../utils/customer-auth");
const { showCustomerTools, serviceWechatId } = require("../../utils/config");
const { returnToParent } = require("../../utils/navigation");

function pointsEntryTitle({ kind, orderNo }) {
  if (kind === "gift") return "赠送积分";
  if (orderNo) return `订单 ${orderNo}`;
  return kind === "order" ? "订单积分" : "积分调整";
}

function displayMembership(membership) {
  if (membership?.status !== "active") return membership;
  const entries = membership.entries.map((entry, index) => {
    const timestamp = new Date(entry.createdAt).getTime();
    const date = Number.isFinite(timestamp) ? new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) : "";
    const reason = entry.kind === "gift" && typeof entry.reason === "string" ? entry.reason.trim() : "";
    return { title: pointsEntryTitle(entry), reason, points: entry.points, date, key: `${entry.orderNo}-${entry.createdAt}-${index}` };
  });
  return { ...membership, entries };
}

Page({
  data: {
    showCustomerTools, serviceWechatId, customer: null, membership: null,
    checking: true, busy: false, applying: false, accepted: false, error: "",
    membershipError: "", applicationName: "", applicationAccepted: false, applicationError: "", copyingReference: false
  },
  onShow() { this.refreshAccount(); },
  onBackTap() { returnToParent("pages/catalog/index"); },
  async refreshAccount() {
    if (this.refreshingAccount || this.data.busy || this.data.applying) return;
    this.refreshingAccount = true;
    this.setData({ checking: true, error: "", membershipError: "" });
    try {
      const customer = await auth.currentCustomer();
      if (customer) {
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
    try {
      this.setData({ membership: displayMembership(await auth.currentMembership()), membershipError: "" });
    } catch (error) {
      if (error.status === 401) this.clearAccount("登录已过期，请重新登录");
      else this.setData({ membership: null, membershipError: error.message });
    }
  },
  clearAccount(error = "") {
    this.setData({
      customer: null, membership: null, accepted: false, error, membershipError: "",
      applicationName: "", applicationAccepted: false, applicationError: ""
    });
  },
  onConsentChange(event) { this.setData({ accepted: event.detail.value.includes("privacy") }); },
  onPrivacyTap() { wx.navigateTo({ url: "/pages/privacy/index" }); },
  onCopyServiceAccount() {
    wx.setClipboardData({
      data: this.data.serviceWechatId,
      success() { wx.showToast({ title: "已复制客服微信号", icon: "none", duration: 2200 }); },
      fail() { wx.showToast({ title: "复制失败，请重试", icon: "none", duration: 2200 }); }
    });
  },
  onCopyMembershipReference() {
    const { membership, copyingReference } = this.data;
    if (copyingReference || membership?.status !== "pending" || !membership.reference) return;
    this.setData({ copyingReference: true });
    wx.setClipboardData({
      data: membership.reference,
      success() { wx.showToast({ title: "已复制申请编号", icon: "none", duration: 2200, mask: false }); },
      fail() { wx.showToast({ title: "复制失败，请重试", icon: "none", duration: 2500, mask: false }); },
      complete: () => this.setData({ copyingReference: false })
    });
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
  onApplicationNameChange(event) {
    const { value } = event.detail;
    if (typeof value === "string") this.setData({ applicationName: value, applicationError: "" });
  },
  onApplicationConsentChange(event) { this.setData({ applicationAccepted: event.detail.value.includes("membership-privacy") }); },
  async onApplySubmit(event) {
    const { customer, membership, membershipError, checking, busy, applying, applicationAccepted } = this.data;
    if (!customer || membershipError || checking || busy || applying || (membership && membership.status !== "rejected")) return;
    const { nickname } = event.detail.value;
    const name = typeof nickname === "string" ? nickname.trim() : "";
    if (!name || !applicationAccepted) {
      this.setData({ applicationError: "请填写昵称并同意会员登记隐私说明" });
      return;
    }
    if (Array.from(name).length > 60) {
      this.setData({ applicationError: "昵称不能超过 60 个字符" });
      return;
    }
    this.setData({ applying: true, applicationError: "" });
    try {
      const result = await auth.applyForMembership(name, applicationAccepted);
      this.setData({ membership: displayMembership(result), applicationName: "", applicationAccepted: false });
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
  onLogoutTap() { this.confirmEndSession(false); },
  onDeleteTap() { this.confirmEndSession(true); },
  confirmEndSession(deleting) {
    if (this.data.busy || this.data.checking || this.data.applying) return;
    wx.showModal({
      title: deleting ? "注销账号？" : "退出登录？",
      content: deleting ? "将删除小程序账号、解除会员关联并退出所有设备。已产生的业务订单和积分记录会保留。" : "退出后仍可浏览鱼单。",
      confirmText: deleting ? "确认注销" : "退出登录",
      confirmColor: deleting ? "#b43232" : "#07544e",
      success: async (result) => {
        if (!result.confirm || this.data.busy || this.data.checking || this.data.applying) return;
        this.setData({ busy: true, error: "" });
        try {
          await auth.endSession(deleting);
          this.clearAccount();
        } catch (error) { this.setData({ error: error.message }); }
        finally { this.setData({ busy: false }); }
      }
    });
  }
});
