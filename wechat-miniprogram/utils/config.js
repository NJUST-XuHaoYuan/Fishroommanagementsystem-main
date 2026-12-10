module.exports = {
  // 正式环境统一通过备案域名访问，避免小程序客户端拦截裸 IP 或 HTTP 请求。
  apiBaseUrl: "https://www.marineforest.com.cn",
  siteId: "all",
  // 暂时隐藏客服会话和商品咨询入口。
  showCustomerTools: false,
  serviceWechatId: "marineforest2024",
  cacheTtlMs: 60 * 1000
};
