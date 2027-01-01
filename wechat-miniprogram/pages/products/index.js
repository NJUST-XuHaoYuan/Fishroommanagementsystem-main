const { fetchCatalog, catalogScope } = require("../../utils/api");
const {
  buildViewModel,
  filterProducts
} = require("../../utils/catalog");
const { getNavigationMetrics, returnToParent } = require("../../utils/navigation");
const { getSiteSelection } = require("../../utils/site-filter");
const {
  beginPublicCatalogRequest,
  isCurrentPublicCatalogRequest,
  startPublicCatalogRefresh,
  stopPublicCatalogRefresh
} = require("../../utils/public-catalog-refresh");
const { handleCardImageError } = require("../../utils/card-video-preview");

// Each local portrait is already facing the title, cropped and coloured at export.
// Wide and long frames leave more room for the profile without enlarging the eye.
// A similar family name is not a match (e.g. 雀鲷科 and 拟雀鲷科).
const familyArt = Object.assign(Object.create(null), {
  "刺尾鱼科": { code: "024", name: "金毛吊", frame: "wide" },
  "雀鲷科": { code: "049", name: "三间雀" },
  "蝴蝶鱼科": { code: "016", name: "三间火箭", frame: "wide" },
  "隆头鱼科": { code: "043", name: "六线龙", frame: "wide" },
  "鰕虎鱼科": { code: "174", name: "林哥虾虎" },
  "拟雀鲷科": { code: "164", name: "紫草莓" },
  "刺盖鱼科": { code: "008", name: "皇后神仙", frame: "long" },
  "蓝子鱼科": { code: "076", name: "七彩狐狸", frame: "wide" },
  "鳚科": { code: "219", name: "澳洲西瓜刨" },
  "鼠目鱼科": { code: "031", name: "麒麟鱼" },
  "鲀科": { code: "097", name: "狗头鲀" },
  "花鮨科": { code: "175", name: "发霉鱼" },
  "鮨科": { code: "182", name: "加州鳄", frame: "wide" },
  "鳞鲀科": { code: "094", name: "鸳鸯炮弹", frame: "long" },
  "后颌䲢科": { code: "048", name: "黄头后颌鰧" },
  "蓝纹鲈科": { code: "055", name: "皇家草莓" },
  "䱵科": { code: "056", name: "长嘴鹰鱼", frame: "long" },
  "天竺鲷科": { code: "032", name: "泗水玫瑰" },
  "镰鱼科": { code: "040", name: "神像", frame: "wide" },
  "箱鲀科": { code: "034", name: "牛角箱鲀" },
  "鱼冬科": { code: "106", name: "七夕斗鱼" },
  "蓑鲉属": { code: "036", name: "狮子鱼", frame: "wide" },
  "拟花鮨属": { code: "220", name: "粉红海金鱼" },
  "刺尾鱼属": { code: "073", name: "一字吊" }
});

const familyAliases = Object.assign(Object.create(null), {
  "虾虎鱼科": "鰕虎鱼科", "雀鲷": "雀鲷科", "神仙鱼科": "刺盖鱼科",
  "炮弹鱼科": "鳞鲀科", "后颌鰧科": "后颌䲢科", "后颌鱼科": "后颌䲢科",
  "鼠䲗科": "鼠目鱼科", "鼠衔鱼科": "鼠目鱼科", "河鲀科": "鲀科"
});

function categoryPlate(category) {
  if (category.majorKey !== "marineFish" || typeof category.key !== "string") return null;
  const name = category.key.trim();
  return familyArt[familyAliases[name] || name] || null;
}

function decodeOption(value) {
  try {
    return decodeURIComponent(value || "");
  } catch (error) {
    return String(value || "");
  }
}

Page({
  data: {
    loading: true,
    refreshing: false,
    error: "",
    categoryKey: "",
    majorKey: "",
    categoryInfo: null,
    majorLabel: "",
    selectedSiteId: "all",
    selectedSiteName: "全部",
    keyword: "",
    products: [],
    filteredSpecimenCount: 0,
    ...getNavigationMetrics(48)
  },

  onLoad(options = {}) {
    const site = getSiteSelection(decodeOption(options.siteId));
    this.setData({
      categoryKey: decodeOption(options.category),
      majorKey: decodeOption(options.majorKey),
      selectedSiteId: site.id,
      selectedSiteName: site.label
    });
    this.loadProducts();
  },

  onResize() {
    this.setData(getNavigationMetrics(48));
  },

  onShow() {
    const site = getSiteSelection();
    if (site.id !== this.data.selectedSiteId) {
      this.setData({ selectedSiteId: site.id, selectedSiteName: site.label });
      this.applySiteFilter();
    }
    startPublicCatalogRefresh(this, () => this.loadProducts({ force: true, refreshing: true }));
  },

  onHide() {
    stopPublicCatalogRefresh(this);
  },

  onUnload() {
    stopPublicCatalogRefresh(this);
  },

  onPullDownRefresh() {
    this.loadProducts({ force: true, refreshing: true });
  },

  async loadProducts(options = {}) {
    const categoryKey = this.data.categoryKey;
    if (!categoryKey) {
      this.setData({ loading: false, refreshing: false, error: "缺少小类信息" });
      wx.stopPullDownRefresh();
      return;
    }

    const app = getApp();
    const requestGeneration = beginPublicCatalogRequest(this);
    const now = Date.now();
    const scope = catalogScope?.();
    const cachedViewModel = app.globalData.catalogViewModel;
    const cacheTtl = 60 * 1000;
    const useCache = !options.force
      && app.globalData.catalogScope === scope
      && now >= Number(app.globalData.loadedAt || 0)
      && app.globalData.catalog
      && cachedViewModel
      && Array.isArray(cachedViewModel.productCards)
      && now - Number(app.globalData.loadedAt || 0) < cacheTtl;

    this.setData({
      loading: !this.catalog || !options.refreshing,
      refreshing: Boolean(options.refreshing),
      error: ""
    });

    try {
      const fullViewModel = useCache ? cachedViewModel : buildViewModel(await fetchCatalog());
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      const categoryInfo = fullViewModel.categories.find((item) => item.key === categoryKey);
      if (!categoryInfo) throw new Error("这个小类当前没有公开可选商品");

      app.globalData.catalog = fullViewModel.catalog;
      app.globalData.catalogViewModel = fullViewModel;
      app.globalData.catalogScope = scope;
      if (!useCache) app.globalData.loadedAt = Date.now();
      this.catalog = fullViewModel.catalog;
      this.fullViewModel = fullViewModel;
      this.applySiteFilter();
      this.setData({ loading: false, refreshing: false, error: "" });
    } catch (error) {
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      app.globalData.catalog = null;
      app.globalData.catalogViewModel = null;
      app.globalData.loadedAt = 0;
      this.catalog = null;
      this.fullViewModel = null;
      this.viewModel = null;
      this.setData({
        loading: false,
        refreshing: false,
        error: error && error.message || "商品列表加载失败",
        categoryInfo: null,
        majorLabel: "",
        products: [],
        filteredSpecimenCount: 0
      });
    } finally {
      if (isCurrentPublicCatalogRequest(this, requestGeneration)) wx.stopPullDownRefresh();
    }
  },

  applySiteFilter() {
    if (!this.catalog || !this.fullViewModel) return;
    const categoryInfo = this.fullViewModel.categories.find((item) => item.key === this.data.categoryKey);
    if (!categoryInfo) return;
    this.viewModel = this.data.selectedSiteId === "all"
      ? this.fullViewModel
      : buildViewModel(this.catalog, this.data.selectedSiteId);
    const siteCategory = this.viewModel.categories.find((item) => item.key === categoryInfo.key);
    const major = this.fullViewModel.majorGroups.find((item) => item.key === categoryInfo.majorKey)
      || this.fullViewModel.majorGroups.find((item) => item.key === this.data.majorKey);
    this.setData({
      categoryInfo: {
        ...categoryInfo,
        plate: categoryPlate(categoryInfo),
        speciesCount: siteCategory ? siteCategory.speciesCount : 0,
        productCount: siteCategory ? siteCategory.productCount : 0,
        specimenCount: siteCategory ? siteCategory.specimenCount : 0
      },
      majorKey: categoryInfo.majorKey,
      majorLabel: major && major.label || "商品分类"
    });
    this.applyFilter(this.data.keyword);
  },

  applyFilter(keyword) {
    if (!this.viewModel) return;
    const nextKeyword = keyword || "";
    const products = filterProducts(this.viewModel, this.data.categoryKey, nextKeyword);
    this.setData({
      keyword: nextKeyword,
      products,
      filteredSpecimenCount: products.reduce((total, item) => total + item.specimenCount, 0)
    });
  },

  onChangeSiteTap() {
    returnToParent("pages/catalog/index");
  },

  onSearchInput(event) {
    this.applyFilter(event.detail.value || "");
  },

  onClearSearch() {
    this.applyFilter("");
  },

  onBackTap() {
    returnToParent("pages/catalog/index");
  },

  onProductTap(event) {
    const productId = event.currentTarget.dataset.id;
    if (!productId) return;
    wx.navigateTo({
      url: `/pages/specimens/index?productId=${encodeURIComponent(productId)}&siteId=${encodeURIComponent(this.data.selectedSiteId)}`
    });
  },

  onRetry() {
    this.loadProducts({ force: true });
  },

  onCardImageError(event) {
    handleCardImageError(this, event, "products");
  },

  onShareAppMessage() {
    const categoryInfo = this.data.categoryInfo;
    const firstProduct = this.data.products[0];
    const scopeLabel = this.data.selectedSiteId === "all" ? "在售商品" : `${this.data.selectedSiteName}在售商品`;
    return {
      title: categoryInfo ? `海洋森林 · ${categoryInfo.label} · ${scopeLabel}` : "海洋森林 · 生物选购",
      path: `/pages/products/index?category=${encodeURIComponent(this.data.categoryKey || "")}&majorKey=${encodeURIComponent(this.data.majorKey || "")}&siteId=${encodeURIComponent(this.data.selectedSiteId)}`,
      imageUrl: firstProduct && firstProduct.image || undefined
    };
  }
});
