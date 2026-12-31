const { fetchCatalog, catalogScope } = require("../../utils/api");
const { showCustomerTools } = require("../../utils/config");
const { refreshServiceContact, clearServiceContact, copyServiceWechat } = require("../../utils/service-contact");
const { buildViewModel, filterProducts } = require("../../utils/catalog");
const { getNavigationMetrics } = require("../../utils/navigation");
const { handleCardImageError } = require("../../utils/card-video-preview");
const { SITE_OPTIONS, getSiteSelection, setSiteSelection } = require("../../utils/site-filter");
const {
  beginPublicCatalogRequest,
  isCurrentPublicCatalogRequest,
  startPublicCatalogRefresh,
  stopPublicCatalogRefresh
} = require("../../utils/public-catalog-refresh");

function decodeKeyword(value) {
  try { return decodeURIComponent(value || "").slice(0, 80); }
  catch (_) { return String(value || "").slice(0, 80); }
}

Page({
  data: {
    chapterTitles: { marine: "Marine Fish", coral: "Corals", invertebrate: "Invertebrates", consumable: "Supplies" },
    showCustomerTools,
    serviceWechatId: "",
    serviceName: "",
    personalService: false,
    copyingServiceWechat: false,
    loading: true,
    refreshing: false,
    error: "",
    keyword: "",
    searching: false,
    searchResults: [],
    searchProductCount: 0,
    majorGroups: [],
    totalProducts: 0,
    totalSpecimens: 0,
    selectedSiteId: "all",
    selectedSiteName: "全部",
    siteOptions: SITE_OPTIONS,
    ...getNavigationMetrics()
  },

  onLoad(options = {}) {
    const site = getSiteSelection(options.siteId);
    this.setData({ selectedSiteId: site.id, selectedSiteName: site.label });
    this.applySearch(decodeKeyword(options.keyword));
    this.loadCatalog();
  },

  onShow() {
    refreshServiceContact(this);
    const site = getSiteSelection();
    if (site.id !== this.data.selectedSiteId) {
      this.setData({ selectedSiteId: site.id, selectedSiteName: site.label });
      this.applySiteFilter();
    }
    startPublicCatalogRefresh(this, () => this.loadCatalog({ force: true, refreshing: true }));
  },

  onHide() {
    clearServiceContact(this);
    stopPublicCatalogRefresh(this);
  },

  onUnload() {
    this._contactRequest = null;
    stopPublicCatalogRefresh(this);
  },

  onPullDownRefresh() {
    refreshServiceContact(this);
    this.loadCatalog({ force: true, refreshing: true });
  },

  async loadCatalog(options = {}) {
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
      && Array.isArray(cachedViewModel.majorGroups)
      && now - Number(app.globalData.loadedAt || 0) < cacheTtl;

    this.setData({
      loading: !this.catalog || !options.refreshing,
      refreshing: Boolean(options.refreshing),
      error: ""
    });

    try {
      const viewModel = useCache ? cachedViewModel : buildViewModel(await fetchCatalog());
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;

      app.globalData.catalog = viewModel.catalog;
      app.globalData.catalogViewModel = viewModel;
      app.globalData.catalogScope = scope;
      if (!useCache) app.globalData.loadedAt = Date.now();
      this.catalog = viewModel.catalog;
      this.fullViewModel = viewModel;
      this.applySiteFilter();
      this.setData({ loading: false, refreshing: false });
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
        error: error && error.message || "公开目录加载失败",
        searchResults: [],
        searchProductCount: 0,
        majorGroups: [],
        totalProducts: 0,
        totalSpecimens: 0
      });
    } finally {
      if (isCurrentPublicCatalogRequest(this, requestGeneration)) wx.stopPullDownRefresh();
    }
  },

  applySiteFilter() {
    if (!this.catalog || !this.fullViewModel) return;
    const viewModel = this.data.selectedSiteId === "all"
      ? this.fullViewModel
      : buildViewModel(this.catalog, this.data.selectedSiteId);
    this.viewModel = viewModel;
    this.setData({
      majorGroups: viewModel.majorGroups,
      totalProducts: viewModel.totalProducts,
      totalSpecimens: viewModel.totalSpecimens
    });
    this.applySearch(this.data.keyword);
  },

  applySearch(keyword) {
    const value = String(keyword || "").slice(0, 80);
    const query = value.trim();
    const searchResults = query && this.viewModel
      ? filterProducts(this.viewModel, "", query).map((item) => ({
        ...item,
        unit: this.viewModel.categories.find((category) => category.key === item.category)?.unit || "条"
      }))
      : [];
    this.setData({ keyword: value, searching: Boolean(query), searchResults, searchProductCount: searchResults.length });
  },

  onSearchInput(event) {
    this.applySearch(event.detail.value);
  },

  onClearSearch() {
    this.applySearch("");
  },

  onSearchProductTap(event) {
    if (this.data.loading || this.data.refreshing || this.data.error) return;
    const product = this.data.searchResults.find((item) => item.id === event.currentTarget.dataset.id);
    if (!product) return;
    wx.navigateTo({
      url: `/pages/specimens/index?productId=${encodeURIComponent(product.id)}&siteId=${encodeURIComponent(this.data.selectedSiteId)}&from=catalog`
    });
  },

  onSearchImageError(event) {
    handleCardImageError(this, event, "searchResults");
  },

  onSiteTap(event) {
    const site = setSiteSelection(event.currentTarget.dataset.siteId);
    if (!site || site.id === this.data.selectedSiteId) return;
    this.setData({ selectedSiteId: site.id, selectedSiteName: site.label });
    if (this.catalog) this.applySiteFilter();
    else if (!this.data.loading) this.loadCatalog({ force: true });
  },

  onClearSite() {
    this.onSiteTap({ currentTarget: { dataset: { siteId: "all" } } });
  },

  onMinorCategoryTap(event) {
    const category = event.currentTarget.dataset.category;
    const majorKey = event.currentTarget.dataset.majorKey;
    if (!category) return;
    wx.navigateTo({
      url: `/pages/products/index?category=${encodeURIComponent(category)}&majorKey=${encodeURIComponent(majorKey || "")}&siteId=${encodeURIComponent(this.data.selectedSiteId)}`
    });
  },

  onRetry() {
    this.loadCatalog({ force: true });
  },

  onFishAnalysisTap() {
    wx.navigateTo({ url: "/pages/fish-analysis/index" });
  },

  onAccountTap() {
    wx.navigateTo({ url: "/pages/account/index" });
  },

  onCopyServiceWechat: copyServiceWechat,

  onShareAppMessage() {
    const query = this.data.keyword.trim();
    return {
      title: `海洋森林 · ${query ? "搜索「" + query + "」" : "生物选购"}${this.data.selectedSiteId === "all" ? "" : " · " + this.data.selectedSiteName}`,
      path: `/pages/catalog/index?siteId=${encodeURIComponent(this.data.selectedSiteId)}${query ? "&keyword=" + encodeURIComponent(query) : ""}`
    };
  }
});
