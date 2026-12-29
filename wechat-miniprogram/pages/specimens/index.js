const { fetchCatalog, catalogScope } = require("../../utils/api");
const { returnToParent, hasNativeBack } = require("../../utils/navigation");
const { getSiteSelection } = require("../../utils/site-filter");
const {
  buildViewModel,
  filterSpecimens,
  groupSpecimens,
  findProduct,
  formatMoney
} = require("../../utils/catalog");
const {
  beginPublicCatalogRequest,
  isCurrentPublicCatalogRequest,
  publicMediaNeedsRefresh,
  startPublicCatalogRefresh,
  stopPublicCatalogRefresh
} = require("../../utils/public-catalog-refresh");
const {
  handleCardImageError,
  handleCardVideoError,
  stopCardVideoPreview,
  toggleCardVideoPreview
} = require("../../utils/card-video-preview");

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
    productId: "",
    speciesId: "",
    context: null,
    parentCategory: "",
    fromCatalog: false,
    unit: "条",
    specimens: [],
    filteredSpecimenCount: 0,
    selectedSiteId: "all",
    selectedSiteName: "全部",
    siteDataReady: false,
    activePreviewId: ""
  },

  onLoad(options = {}) {
    const site = getSiteSelection(decodeOption(options.siteId));
    this.setData({
      nativeBack: hasNativeBack(options.from === "catalog" ? "pages/catalog/index" : "pages/products/index"),
      fromCatalog: options.from === "catalog",
      productId: decodeOption(options.productId),
      speciesId: decodeOption(options.speciesId),
      selectedSiteId: site.id,
      selectedSiteName: site.label
    });
    this.loadSpecimens();
  },

  onShow() {
    const site = getSiteSelection();
    this.setData({ selectedSiteId: site.id, selectedSiteName: site.label });
    startPublicCatalogRefresh(this, () => this.loadSpecimens({ force: true, refreshing: !this.data.loading }));
  },

  onHide() {
    stopPublicCatalogRefresh(this);
    stopCardVideoPreview(this);
    // Unmount signed media before the page can resume with expired sources.
    this.setData({ loading: true, refreshing: false });
  },

  onUnload() {
    stopPublicCatalogRefresh(this);
    stopCardVideoPreview(this, { clearData: false });
  },

  onPullDownRefresh() {
    this.loadSpecimens({ force: true, refreshing: true });
  },

  async loadSpecimens(options = {}) {
    if (this.__publicCatalogIsVisible === false) return;
    stopCardVideoPreview(this);
    const productId = this.data.productId;
    const speciesId = this.data.speciesId;
    if (!productId && !speciesId) {
      this.setData({ loading: false, error: "缺少商品编号" });
      return;
    }

    const app = getApp();
    const requestGeneration = beginPublicCatalogRequest(this);
    const now = Date.now();
    const cacheTtl = 60 * 1000;
    const scope = catalogScope?.();
    const cachedViewModel = app.globalData.catalogViewModel;
    const useCache = !options.force
      && app.globalData.catalogScope === scope
      && now >= Number(app.globalData.loadedAt || 0)
      && cachedViewModel
      && Array.isArray(cachedViewModel.productCards)
      && now - Number(app.globalData.loadedAt || 0) < cacheTtl;

    this.setData({
      loading: !options.refreshing,
      refreshing: Boolean(options.refreshing),
      error: ""
    });

    try {
      const viewModel = useCache ? cachedViewModel : buildViewModel(await fetchCatalog());
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      const product = productId ? findProduct(viewModel, productId) : null;
      const species = speciesId
        ? viewModel.speciesCards.find((item) => item.id === speciesId)
        : null;
      if (productId && !product) throw new Error("这个商品当前没有公开库存");
      if (!productId && !species) throw new Error("这个品种当前没有公开库存");

      const context = product ? {
        name: product.name,
        subtitle: `${product.speciesName} · ${product.size} · ${product.origin}`,
        image: product.image,
        specimenCount: product.specimenCount,
        priceRange: product.priceText,
        priceNote: product.priceNote
      } : species;

      app.globalData.catalog = viewModel.catalog;
      app.globalData.catalogViewModel = viewModel;
      app.globalData.catalogScope = scope;
      if (!useCache) app.globalData.loadedAt = Date.now();
      this.viewModel = viewModel;

      wx.setNavigationBarTitle({ title: context.name });
      const parentCategory = (product || species).category;
      this.setData({ context, parentCategory,
        nativeBack: this.data.fromCatalog ? hasNativeBack("pages/catalog/index")
          : hasNativeBack("pages/products/index", parent => !!parentCategory && parent.categoryKey === parentCategory),
        unit: viewModel.categories.find((item) => item.key === (product || species).category)?.unit || "条" });
      this.showAllStock();
      this.setData({ loading: false, refreshing: false });
    } catch (error) {
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      app.globalData.catalog = null;
      app.globalData.catalogViewModel = null;
      app.globalData.loadedAt = 0;
      this.viewModel = null;
      this.setData({
        loading: false,
        refreshing: false,
        error: error && error.message || "可选个体加载失败",
        context: null,
        specimens: [],
        filteredSpecimenCount: 0,
        siteDataReady: false
      });
    } finally {
      if (isCurrentPublicCatalogRequest(this, requestGeneration)) wx.stopPullDownRefresh();
    }
  },

  showAllStock() {
    if (!this.viewModel) return;
    stopCardVideoPreview(this);
    const selection = {
      productId: this.data.productId,
      speciesId: this.data.productId ? "" : this.data.speciesId
    };
    const allSpecimens = filterSpecimens(this.viewModel, selection, "all");
    const siteDataReady = allSpecimens.every((item) => Boolean(item.siteId));
    const specimens = !siteDataReady && this.data.selectedSiteId !== "all" ? [] : filterSpecimens(this.viewModel, {
      ...selection, siteId: this.data.selectedSiteId
    }, "all");
    const prices = specimens.map((item) => item.price).filter((price) => price > 0);
    const minPrice = prices.length ? Math.min(...prices) : 0;
    const maxPrice = prices.length ? Math.max(...prices) : 0;
    const priceRange = !specimens.length ? "暂无库存"
      : this.data.productId || minPrice === maxPrice ? formatMoney(minPrice)
      : `${formatMoney(minPrice)}-${formatMoney(maxPrice)}`;
    this.setData({
      context: this.data.context ? {
        ...this.data.context,
        specimenCount: specimens.length,
        priceRange,
        priceNote: this.data.productId && minPrice > 0 ? "起" : ""
      } : null,
      specimens: groupSpecimens(specimens),
      filteredSpecimenCount: specimens.length,
      siteDataReady
    });
  },

  onChangeSiteTap() {
    returnToParent("pages/catalog/index");
  },

  onBackTap() {
    if (this.data.fromCatalog) {
      returnToParent("pages/catalog/index");
      return;
    }
    const category = this.data.parentCategory;
    returnToParent(category ? "pages/products/index" : "pages/catalog/index", category ? { category } : {});
  },

  onSpecimenTap(event) {
    stopCardVideoPreview(this);
    const stockItemId = event.currentTarget.dataset.id;
    if (!stockItemId) return;
    const group = this.data.specimens.find((item) => item.id === stockItemId);
    wx.navigateTo({
      url: `/pages/detail/index?stockItemId=${encodeURIComponent(stockItemId)}${group && group.grouped ? "&group=1" : ""}`
    });
  },

  onRetry() {
    this.loadSpecimens({ force: true });
  },

  onPreviewToggle(event) {
    if (this.__publicCatalogIsVisible === false || this.data.loading || this.data.refreshing || this.data.error) return;
    const id = String(event && event.currentTarget && event.currentTarget.dataset.id || "");
    const item = this.data.specimens.find((entry) => String(entry.id) === id);
    if (item && publicMediaNeedsRefresh(item.previewVideo)) {
      wx.showToast({ title: "正在更新视频，请稍后再点", icon: "none" });
      void this.loadSpecimens({ force: true, refreshing: true });
      return;
    }
    toggleCardVideoPreview(this, event);
  },

  onPreviewError(event) {
    handleCardVideoError(this, event);
  },

  onCardImageError(event) {
    handleCardImageError(this, event, "specimens");
  },

  onShareAppMessage() {
    const context = this.data.context;
    const query = this.data.productId
      ? `productId=${encodeURIComponent(this.data.productId)}`
      : `speciesId=${encodeURIComponent(this.data.speciesId || "")}`;
    return {
      title: context ? `海洋森林 · ${context.name} · ${this.data.selectedSiteId === "all" ? "可选个体" : this.data.selectedSiteName + "库存"}` : "海洋森林 · 生物选购",
      path: `/pages/specimens/index?${query}&siteId=${encodeURIComponent(this.data.selectedSiteId)}`,
      imageUrl: context && context.image || undefined
    };
  }
});
