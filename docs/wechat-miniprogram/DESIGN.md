---
name: 海洋森林微信小程序
description: 生物选购与会员服务共用的浅色版式、颜色和控件。
colors:
  engraving: "#102f60"
  brand-dark: "#102f60"
  brand: "#174f9f"
  action: "#1558ad"
  brand-soft: "#e9f1fc"
  ink: "#101b2b"
  muted: "#576579"
  line: "#d1d9e4"
  surface: "#fff"
  canvas: "#f2f4f8"
  surface-soft: "#f2f4f8"
  healthy: "#15654f"
  healthy-soft: "#e6f5ee"
  gold: "#8a520e"
  coral: "#b33319"
  price: "#b33319"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, Helvetica Neue, PingFang SC, Microsoft YaHei, sans-serif"
    fontSize: "26px"
    fontWeight: 600
    lineHeight: "34px"
    letterSpacing: "0.4px"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Helvetica Neue, PingFang SC, Microsoft YaHei, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: "24px"
  figures:
    fontFamily: "-apple-system, BlinkMacSystemFont, Helvetica Neue, PingFang SC, Microsoft YaHei, sans-serif"
    fontSize: "21px"
    fontWeight: 600
    lineHeight: "26px"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Helvetica Neue, PingFang SC, Microsoft YaHei, sans-serif"
    fontSize: "14px"
    lineHeight: 1.5
  label:
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "17px"
rounded:
  radius: "14px"
  product: "18px"
  section: "20px"
  pill: "99px"
spacing:
  gutter: "16px"
  grid-gap: "12px"
components:
  primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    padding: "10px 16px"
  secondary:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand}"
    rounded: "{rounded.pill}"
  search:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.radius}"
    padding: "0 14px"
  wallet-tab:
    textColor: "{colors.muted}"
    padding: "0"
  specimen-tag:
    backgroundColor: "{colors.healthy-soft}"
    textColor: "{colors.healthy}"
    typography: "{typography.label}"
    rounded: "7px"
    padding: "2px 6px"
  product-copy:
    typography: "{typography.title}"
    textColor: "{colors.ink}"
    padding: "11px 13px 13px"
---

# 海洋森林微信小程序 · 浅色版

首页的蓝墨铜版画用于识别大类。进入某个科后保留一幅鱼头特写，下一行开始展示可选个体的实拍照片和视频。会员服务沿用同一套浅灰背景、白色分组、蓝色图标和数字。

## 颜色与文字

以 `wechat-miniprogram/app.wxss` 的变量为准。版画蓝用于品牌、常规价格和余额。亮蓝突出操作和选中项。海松绿表示常规状态，琥珀色标记到货，珊瑚红用于特价和错误。状态旁始终保留文字。

首页抬头的「海洋森林」与「生物选购」共用字号和字距。品牌用深蓝，选购用稍轻的蓝字，两端与手写标语及英文对齐。首页样式只内嵌这八个字的 [Noto Serif SC](https://fonts.google.com/specimen/Noto+Serif+SC) 字体子集，保留系统宋体作为后备。字体授权随包保存在 `assets/LICENSE-NotoSerifSC.txt`。更换抬头文字时需同步更新子集。

列表名称、正文、价格和余额用系统字体。价格使用等宽齐线数字。名称和规格允许折行，价格与单位分级显示。

## 版面

| 屏宽 | 页边距 | 列距 |
| --- | --- | --- |
| 359px 及以下 | 12px | 10px |
| 360 至 409px | 16px | 12px |
| 410 至 599px | 18px | 14px |
| 600px 及以上 | 28px | 22px |

- 首页大类间距 16px。两列小类、商品和个体在 600px 起改为三列。大类从手册封面取景，窄屏检查珊瑚枝头和鱼嘴。分类页按[分科图版](分科图版.md)取景，鱼嘴朝向科名，保留眼睛和吻部。
- 商品卡和个体卡的常规画幅为 7∶5。单张横跨各列居中，最大宽度 540px，画幅为 3∶2。首页搜索和分科列表共用商品卡。混合场地或地点未知时只显示数量。
- 会员卡以铜版画和细线纹样衬托会员编号、积分与储值。签到状态占一行，点击查看进度。四项会员服务等宽对齐，窄屏优先保留文字和券数。
- 个人资料、鱼病分析与积分商城保持左图右数。资料编号和专属客服可复制。鱼病分析提交按钮显示当次积分报价，并保留授权和扣分确认。积分商城的筛选条件、购物车和兑换确认分别管理。

## 控件与反馈

- 分隔线默认为 1px，达到 2dppx 时共享细线为 0.5px。白色内容区用间距和细线分组，只有浮层和选中项需要轻阴影。
- 搜索框聚焦时边框变蓝。分段选择器用白色滑块、蓝字和字重标识当前状态，最小热区高 44px。主要按钮默认最小高 50px，禁用时用浅灰底和蓝灰文字。
- 通用过渡为 200ms。开启减少动态效果时停用共享过渡与骨架屏动画。弹层要避开底部安全区，编辑时核对键盘与长地址。
