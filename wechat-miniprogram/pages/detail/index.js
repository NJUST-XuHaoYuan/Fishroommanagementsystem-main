const { fetchCatalog, fetchBioRecords, catalogScope } = require("../../utils/api");
const { showCustomerTools } = require("../../utils/config");
const { returnToParent, hasNativeBack } = require("../../utils/navigation");
const { specimenContactCard } = require("../../utils/contact-card");
const {
  buildViewModel,
  findSpecimen,
  filterSpecimens,
  groupSpecimens,
  normalizeTimeline
} = require("../../utils/catalog");
const {
  beginPublicCatalogRequest,
  isCurrentPublicCatalogRequest,
  publicMediaNeedsRefresh,
  startPublicCatalogRefresh,
  stopPublicCatalogRefresh
} = require("../../utils/public-catalog-refresh");

Page({
  data: {
    showCustomerTools,
    loading: true,
    refreshing: false,
    error: "",
    stockItemId: "",
    groupMode: false,
    members: [],
    contactCard: null,
    specimen: null,
    timeline: [],
    imagePreview: [],
    imageGeneration: 0,
    imageErrorCount: 0,
    videoOpeningId: "",
    videoErrorId: "",
    videoErrorText: ""
  },

  onLoad(options = {}) {
    let stockItemId = "";
    try { stockItemId = decodeURIComponent(options.stockItemId || ""); }
    catch (_) { /* An incomplete shared link uses the normal missing-ID state. */ }
    this.setData({ stockItemId, nativeBack: hasNativeBack("pages/specimens/index"), groupMode: options.group === "1" });
    this.loadDetail(stockItemId);
  },

  onShow() {
    this.__detailUnloaded = false;
    this.__videoOpenGeneration = Number(this.__videoOpenGeneration || 0) + 1;
    this.__openingTimelineVideo = false;
    this.setData({ videoOpeningId: "" });
    startPublicCatalogRefresh(this, () => this.loadDetail(this.data.stockItemId, { force: true, refreshing: true }));
  },

  onHide() {
    stopPublicCatalogRefresh(this);
    // Remove media nodes before iOS can restore them with yesterday's URLs.
    // The foreground request remounts them only after fresh data arrives.
    this.setData({ loading: true });
  },

  onUnload() {
    this.__detailUnloaded = true;
    this.__videoOpenGeneration = Number(this.__videoOpenGeneration || 0) + 1;
    stopPublicCatalogRefresh(this);
  },

  onPullDownRefresh() {
    this.loadDetail(this.data.stockItemId, { force: true, refreshing: true });
  },

  async ensureViewModel(force, requestGeneration) {
    const app = getApp();
    const cacheTtl = 60 * 1000;
    const scope = catalogScope?.();
    const age = Date.now() - Number(app.globalData.loadedAt || 0);
    const cacheIsFresh = app.globalData.catalogViewModel
      && app.globalData.catalogScope === scope && age >= 0 && age < cacheTtl;
    if (!force && cacheIsFresh) return { viewModel: app.globalData.catalogViewModel, scope, cached: true };
    const catalog = await fetchCatalog();
    if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return null;
    return { viewModel: buildViewModel(catalog), scope, cached: false, loadedAt: Date.now() };
  },

  async loadDetail(stockItemId, options = {}) {
    if (!stockItemId) {
      this.setData({
        loading: false,
        error: "缺少个体编号"
      });
      return;
    }
    const requestGeneration = beginPublicCatalogRequest(this);

    this.setData({
      loading: !options.refreshing || this.data.loading,
      refreshing: Boolean(options.refreshing),
      error: ""
    });

    try {
      // A background page may still have the previous video's signed URL.
      // Resolve current visibility before requesting its fresh timeline.
      const result = await this.ensureViewModel(Boolean(options.force), requestGeneration);
      if (!result || !isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      const { viewModel, scope } = result;
      if (scope !== catalogScope?.()) throw new Error("所在地加载失败，请重试");
      const specimen = findSpecimen(viewModel, stockItemId);
      if (!specimen) throw new Error("这个个体当前没有公开库存");
      const records = await fetchBioRecords(stockItemId);
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      if (scope !== catalogScope?.()) throw new Error("所在地加载失败，请重试");
      if (!result.cached) {
        const app = getApp();
        app.globalData.catalog = viewModel.catalog;
        app.globalData.catalogViewModel = viewModel;
        app.globalData.catalogScope = scope;
        app.globalData.loadedAt = result.loadedAt;
      }
      const group = this.data.groupMode
        ? groupSpecimens(filterSpecimens(viewModel, { productId: specimen.productId }, "all"))
          .find((item) => item.members.some((member) => member.id === stockItemId))
        : null;
      const members = group ? group.members : [];
      const timeline = normalizeTimeline(records, specimen);
      // The hero is often the same photo as a timeline entry. The gallery
      // opens originals once each, while load/error events belong to previews.
      const originals = new Set();
      const currentImageSources = new Set();
      if (specimen.image) {
        originals.add(specimen.originalImage || specimen.image);
        currentImageSources.add(specimen.image);
      }
      for (const record of timeline) {
        record.photos.forEach((src) => originals.add(src));
        record.photoPreviews.forEach((src) => currentImageSources.add(src));
        record.videoItems.forEach(({ poster }) => { if (poster) currentImageSources.add(poster); });
      }
      this.__currentImageSources = currentImageSources;
      // Background updates keep unchanged image nodes, including failed ones.
      // Clear their failures only after a load event or a manual remount.
      this.__failedImageSources = options.refreshing
        ? new Set(Array.from(this.__failedImageSources || []).filter((src) => currentImageSources.has(src)))
        : new Set();
      this.setData({
        loading: false,
        refreshing: false,
        specimen,
        nativeBack: hasNativeBack("pages/specimens/index", parent => parent.productId
          ? parent.productId === specimen.productId : !!parent.speciesId && parent.speciesId === specimen.speciesId),
        stockItemId,
        members,
        timeline,
        imagePreview: Array.from(originals),
        imageGeneration: this.data.imageGeneration + 1,
        imageErrorCount: this.__failedImageSources.size,
        videoErrorId: "",
        videoErrorText: "",
        contactCard: specimenContactCard(specimen, members.length || 1)
      });
    } catch (error) {
      if (!isCurrentPublicCatalogRequest(this, requestGeneration)) return;
      const app = getApp();
      app.globalData.catalog = null;
      app.globalData.catalogViewModel = null;
      app.globalData.loadedAt = 0;
      this.__currentImageSources = null;
      this.__failedImageSources = new Set();
      this.setData({
        loading: false,
        refreshing: false,
        error: error && error.message || "详情加载失败",
        specimen: null,
        members: [],
        contactCard: null,
        timeline: [],
        imagePreview: [],
        imageErrorCount: 0,
        videoOpeningId: "",
        videoErrorId: "",
        videoErrorText: ""
      });
    } finally {
      if (isCurrentPublicCatalogRequest(this, requestGeneration)) {
        wx.stopPullDownRefresh();
      }
    }
  },

  onRetry() {
    this.loadDetail(this.data.stockItemId, { force: true });
  },

  onBackTap() {
    const specimen = this.data.specimen;
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const parent = pages[pages.length - 2];
    if (specimen && parent && parent.route === "pages/specimens/index"
      && parent.data && !parent.data.productId && parent.data.speciesId === specimen.speciesId) {
      returnToParent("pages/specimens/index", { speciesId: specimen.speciesId });
      return;
    }
    const productId = specimen && specimen.productId;
    returnToParent(productId ? "pages/specimens/index" : "pages/catalog/index", productId ? { productId } : {});
  },

  onPreviewImage(event) {
    if (this.__detailUnloaded || this.data.loading || this.data.error) return;
    if (this.data.refreshing) {
      wx.showToast({ title: "正在更新媒体，请稍后重试", icon: "none" });
      return;
    }
    const { src, original, imageGeneration } = event.currentTarget.dataset;
    if (imageGeneration !== undefined && Number(imageGeneration) !== this.data.imageGeneration) return;
    const current = original || src;
    const urls = this.data.imagePreview || [];
    if (!this.__currentImageSources?.has(src) || !urls.includes(current)) return;
    if (urls.some((url) => publicMediaNeedsRefresh(url))) {
      wx.showToast({ title: "正在更新图片，请稍后再点", icon: "none" });
      void this.loadDetail(this.data.stockItemId, { force: true, refreshing: true });
      return;
    }
    wx.previewImage({
      current,
      urls
    });
  },

  onDetailImageError(event) {
    this.updateDetailImageState(event, true);
  },

  onDetailImageLoad(event) {
    this.updateDetailImageState(event, false);
  },

  updateDetailImageState(event, failed) {
    if (this.__detailUnloaded || this.data.loading || this.data.error) return;
    const dataset = event && event.currentTarget && event.currentTarget.dataset || {};
    const src = String(dataset.src || "");
    if (!src || Number(dataset.imageGeneration) !== this.data.imageGeneration) return;
    if (!this.__currentImageSources?.has(src)) return;
    const failures = this.__failedImageSources || (this.__failedImageSources = new Set());
    if (failed) failures.add(src);
    else failures.delete(src);
    if (this.data.imageErrorCount !== failures.size) this.setData({ imageErrorCount: failures.size });
  },

  onReloadDetailImages() {
    if (this.__detailUnloaded || this.data.loading || this.data.refreshing || !this.data.imageErrorCount) return;
    // The loading branch unmounts failed images so even unchanged URLs retry.
    return this.loadDetail(this.data.stockItemId, { force: true });
  },

  onPlayTimelineVideo(event) {
    if (this.__detailUnloaded || this.__openingTimelineVideo || this.data.loading || this.data.error) return;
    // A foreground refresh may still be replacing expired signed media URLs.
    // Keep native preview on a subsequent user tap, after current data arrives.
    if (this.data.refreshing) {
      wx.showToast({ title: "正在更新媒体，请稍后重试", icon: "none" });
      return;
    }
    const dataset = event && event.currentTarget && event.currentTarget.dataset || {};
    const record = this.data.timeline.find((item) => item.id === dataset.recordId);
    const video = record && (record.videoItems || []).find((item) => item.index === Number(dataset.videoIndex));
    if (!video) {
      wx.showToast({ title: "视频记录已更新，请重新加载", icon: "none" });
      return;
    }
    // A throttled timer or a late resume must not hand the native player an
    // expired address. Keep the viewer call on the next synchronous user tap.
    if (publicMediaNeedsRefresh(video.src, Date.now(), 2 * 60 * 1000)
      || (video.poster && publicMediaNeedsRefresh(video.poster))) {
      wx.showToast({ title: "正在更新视频，请稍后再点", icon: "none" });
      void this.loadDetail(this.data.stockItemId, { force: true, refreshing: true });
      return;
    }
    if (typeof wx.previewMedia !== "function") {
      this.setData({ videoErrorId: video.id, videoErrorText: "当前微信版本不支持视频预览，请升级微信后重试。" });
      return;
    }

    const generation = Number(this.__videoOpenGeneration || 0) + 1;
    this.__videoOpenGeneration = generation;
    this.__openingTimelineVideo = true;
    this.setData({ videoOpeningId: video.id, videoErrorId: "", videoErrorText: "" });
    const isCurrent = () => !this.__detailUnloaded && this.__videoOpenGeneration === generation;
    const finish = () => {
      if (!isCurrent()) return;
      this.__openingTimelineVideo = false;
      this.setData({ videoOpeningId: "" });
    };
    const fail = (error) => {
      if (!isCurrent() || /cancel/i.test(String(error && error.errMsg || ""))) return;
      this.setData({
        videoErrorId: video.id,
        videoErrorText: "视频暂时无法打开，请重新加载视频后再试。"
      });
    };
    const source = { url: video.src, type: "video" };
    if (video.poster) source.poster = video.poster;
    try {
      // Open directly from the tap. The native viewer is independent of the
      // timeline's periodic refresh and does not mount an iOS player per row.
      wx.previewMedia({ sources: [source], current: 0, fail, complete: finish });
    } catch (error) {
      fail(error);
      finish();
    }
  },

  onReloadTimelineVideos() {
    this.loadDetail(this.data.stockItemId, { force: true, refreshing: true });
  },

  onShareAppMessage() {
    const specimen = this.data.specimen;
    return {
      title: specimen ? `海洋森林 · ${specimen.productName} · 库存 ${this.data.members.length || 1} ${specimen.unit}` : "海洋森林 · 商品详情",
      path: `/pages/detail/index?stockItemId=${encodeURIComponent(this.data.stockItemId || "")}${this.data.groupMode ? "&group=1" : ""}`,
      imageUrl: specimen && specimen.image || undefined
    };
  }
});
