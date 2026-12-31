// 会员申请和个人资料共用字段及长度上限。
module.exports = [
  { key: "name", label: "用户名", limit: 60, hint: "填写用户名" },
  { key: "wechat", label: "微信号", limit: 64, hint: "填写微信号（选填）" },
  { key: "phone", label: "联系电话", limit: 32, hint: "填写联系电话（选填）" },
  { key: "address", label: "地址", limit: 300, hint: "填写详细地址（选填）" }
];
