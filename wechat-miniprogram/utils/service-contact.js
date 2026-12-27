const { currentServiceWechat } = require("./customer-auth");
const { serviceWechatId } = require("./config");
const publicContact = { serviceWechatId, serviceName: "", personalService: false };

// Each visible page reads its own contact. Never reuse an earlier account's
// contact while the current binding is still being checked.
function clearServiceContact(page) {
  page._contactRequest = null;
  page.setData({ serviceWechatId: "", serviceName: "", personalService: false });
}

async function refreshServiceContact(page) {
  const pending = currentServiceWechat();
  if (!pending) {
    page._contactRequest = null;
    page.setData(publicContact);
    return;
  }
  clearServiceContact(page);
  page._contactRequest = pending;
  const contact = await pending.catch(() => null);
  if (page._contactRequest !== pending) return;
  page._contactRequest = null;
  // An assigned employee can have a name but no published WeChat ID.
  page.setData({
    serviceWechatId: contact?.serviceWechatId || serviceWechatId,
    serviceName: contact?.serviceName || "",
    personalService: Boolean(contact?.serviceWechatId)
  });
}

function copyServiceWechat() {
  const { serviceWechatId, personalService, copyingServiceWechat } = this.data;
  if (copyingServiceWechat || !serviceWechatId) return;
  this.setData({ copyingServiceWechat: true });
  wx.setClipboardData({
    data: serviceWechatId,
    success: () => wx.showToast({
      title: personalService ? "已复制专属客服微信号" : "已复制公共微信号",
      icon: "none", duration: 2200, mask: false
    }),
    fail: () => wx.showToast({ title: "复制失败，请长按微信号复制", icon: "none", duration: 2500, mask: false }),
    complete: () => this.setData({ copyingServiceWechat: false })
  });
}

module.exports = { refreshServiceContact, clearServiceContact, copyServiceWechat };
