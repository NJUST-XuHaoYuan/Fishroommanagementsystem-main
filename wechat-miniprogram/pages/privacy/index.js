const { refreshServiceContact, clearServiceContact, copyServiceWechat } = require("../../utils/service-contact");

Page({
  data: { serviceWechatId: "", serviceName: "", personalService: false, copyingServiceWechat: false },
  onShow() { refreshServiceContact(this); },
  onHide() { clearServiceContact(this); },
  onUnload() { this._contactRequest = null; },
  onCopyServiceWechat: copyServiceWechat,
  onPrivacyContractTap() {
    wx.openPrivacyContract({ fail() { wx.showToast({ title: "平台隐私指引暂不可用", icon: "none" }); } });
  }
});
