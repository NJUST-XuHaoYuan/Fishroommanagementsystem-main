const { currentServiceWechat } = require("./customer-auth");
const { serviceWechatId } = require("./config");

// Each visible page reads its own contact. Never reuse an earlier account's
// number while the current binding is still being checked.
function clearServiceContact(page) {
  page._contactRequest = null;
  page.setData({ serviceWechatId: "", personalService: false });
}

async function refreshServiceContact(page) {
  const pending = currentServiceWechat();
  if (!pending) {
    page._contactRequest = null;
    page.setData({ serviceWechatId, personalService: false });
    return;
  }
  clearServiceContact(page);
  page._contactRequest = pending;
  const id = await pending.catch(() => "");
  if (page._contactRequest !== pending) return;
  page._contactRequest = null;
  page.setData({ serviceWechatId: id || serviceWechatId, personalService: Boolean(id) });
}

function copyServiceWechat() {
  if (this.data.copyingServiceWechat || !this.data.serviceWechatId) return;
  this.setData({ copyingServiceWechat: true });
  wx.setClipboardData({
    data: this.data.serviceWechatId,
    success: () => wx.showToast({ title: "已复制，可到微信添加朋友", icon: "none", duration: 2200, mask: false }),
    fail: () => wx.showToast({ title: "复制失败，请长按微信号复制", icon: "none", duration: 2500, mask: false }),
    complete: () => this.setData({ copyingServiceWechat: false })
  });
}

module.exports = { refreshServiceContact, clearServiceContact, copyServiceWechat };
