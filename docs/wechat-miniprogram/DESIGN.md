---
name: 海洋森林微信小程序
description: 海水生物图录与会员服务共用的版式、颜色和控件。
colors:
  engraving: "#132f61"
  brand-dark: "#173665"
  brand: "#234e88"
  ink: "#19293c"
  muted: "#606d7c"
  line: "#c5cfdb"
  surface: "#fff"
  surface-soft: "#f4f6f9"
  healthy: "#195546"
  healthy-soft: "#eaf4ef"
  gold: "#795414"
  coral: "#933830"
  price: "#a23927"
typography:
  display:
    fontFamily: "Songti SC, STSong, Noto Serif CJK SC, Source Han Serif SC, SimSun, serif"
    fontSize: "27px"
    fontWeight: 700
    lineHeight: "36px"
    letterSpacing: "2px"
  title:
    fontFamily: "Songti SC, STSong, Noto Serif CJK SC, Source Han Serif SC, SimSun, serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: "26px"
    letterSpacing: "0.6px"
  figures:
    fontFamily: "Baskerville, Times New Roman, Noto Serif, Songti SC, STSong, Noto Serif CJK SC, Source Han Serif SC, SimSun, serif"
    fontSize: "22px"
    fontWeight: 500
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
  radius: "2px"
spacing:
  gutter: "20px"
  grid-gap: "16px"
components:
  primary:
    backgroundColor: "{colors.brand-dark}"
    textColor: "{colors.surface}"
    rounded: "{rounded.radius}"
    padding: "10px 16px"
  secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.brand-dark}"
    rounded: "{rounded.radius}"
    padding: "0 5px"
  search:
    backgroundColor: "{colors.surface}"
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
    rounded: "{rounded.radius}"
    padding: "2px 6px"
  minor-link:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    padding: "15px 0 14px"
  product-copy:
    typography: "{typography.title}"
    textColor: "{colors.ink}"
    padding: "12px 0 0"
---

# Design System: 海洋森林微信小程序

## Overview

**Creative North Star: "海洋收藏图录"**

首页用蓝墨铜版画为大类开篇。翻到具体生物，照片和视频占据主位，图下依次读到名称、规格与价格。详情页把观察记录按时间排开，方便辨认同一个体的变化。

会员中心、积分明细、积分商城和券包沿用图录的白底、宋体标题和细分隔线。签到弹层直接用“首次签到”或“已连签 N 天”作标题。隐私说明沿用同一套标题和正文层级。

**Key Characteristics:**
- 分类页右侧用无框鱼头特写，鱼嘴朝向左侧科名，露出完整眼睛和吻部。
- 实拍图与图注左边对齐，价格使用等宽数字。
- 选中的页签下方有一道短蓝线。

## Colors

白纸上以深蓝标出阅读顺序，用少量暖色提示需要留意的事实。

### Primary

**版画蓝**（#132f61）用于章节、常规价格和选中项。**深海蓝**（#173665）用于主按钮底色和次按钮描边。**墨水蓝**（#234e88）用于焦点和主按钮按下状态。

### Secondary

**海松绿**（#195546）配浅绿底用于常规个体标签。**琥珀色**（#795414）提示到货或待处理。**珊瑚红**（#933830）提示表单错误，**砖红**（#a23927）标出特价或异常标签。

### Neutral

**石墨色**（#19293c）写名称与正文。**蓝灰**（#606d7c）写注释。白底上用浅灰蓝线（#c5cfdb）划分内容，淡灰底（#f4f6f9）承接空白媒体与禁用主按钮。

## Typography

中文标题优先宋体，价格优先 Baskerville，正文沿用平台界面字体。数字启用齐线与等宽字形，让金额便于逐行比较。

### Hierarchy

- **大类标题**用宋体（27px/36px，700），字距 2px。详情名称放大到 28px。
- **商品与个体名称**用宋体（19px/26px，700），字距 0.6px。
- **列表价格**用衬线数字（22px/26px，500），单位退到界面字体（12px/18px）。
- **正文**为 14px，默认行高 1.5。个体标签为 12px/17px，字重 500。

## Layout

页面默认左右各留 20px，商品列间距 16px。宽度不超过 359px 时两者收至 14px 和 12px，达到 410px 后增至 22px 和 18px，达到 600px 后为 28px 和 22px。首页小类、商品和个体列表从两列转成三列的分界为 600px。

首页章节间隔 26px，小类列间距 28px。屏宽不超过 374px 时，小类列间距减至 18px，隐藏英文副题。右侧插图通常宽 146px。「无脊椎」单独留出 154px，取手册封面右下角的珊瑚。保留左下枝头到上方的斜向轮廓，文字折行时也避开上方的鱼鳍。

商品分类页的鱼头特写宽 124px，靠右贴齐上下分隔线，与左侧文字至少间隔 10px。导出蓝墨白底图，页面直接显示，不叠彩色底板。

## Elevation & Depth

列表靠留白和细线分层。常规分隔线为 1px，屏幕分辨率达到 2dppx 后共享细线为 0.5px。章节顶线保持 1px。签到进度中，今日圆点外的白蓝双环用于定位当天。

## Shapes

搜索框、按钮和个体标签以 2px 微圆角收边。照片直角裁切，右上角数量底衬为 1px 圆角。视频播放键和签到节点使用圆形。

## Components

- **章节和小类**以手册原画识别章节。章头至少高 102px，小类整行至少高 56px，按下时底色变浅灰，箭头右移 2px。
- **搜索**用细框包住输入和清空操作。整体至少高 46px，聚焦时边框变蓝，清空热区至少为 44px 见方。
- **商品与个体**以实拍图为主。常规图为 4∶3，单项横跨各列居中，最大宽度 540px，图为 3∶2。图注上留 12px。按下时整项不透明度降至 78%。
- **状态标签**紧跟所属个体，标签之间留 5px，可换行。到货、异常和特价保留文字说明。
- **页签**以深色字和底线共同标明选择。积分明细与券包使用 32px × 2px 底线，首页城市使用 36px 宽底线，热区高度至少 48px。
- **操作按钮**以实底确认，以白底描边加入购物车。默认最小高度 48px，商城详情并排操作时左右内边距减至 5px。禁用主操作时改用淡灰底与蓝灰文字。
- **反馈**共用 200ms 过渡。减少动态效果时共享过渡归零，骨架屏停止扫光。

## Do's and Don'ts

### Do:

- **Do** 在首页窄屏优先收紧列距，保留完整的鱼吻和珊瑚枝头。
- **Do** 让 19px 商品名与实拍图共用左边线。

### Don't:

- **Don't** 给商品照片另加外框或投影。
- **Don't** 把特价砖红用于常规价格。
