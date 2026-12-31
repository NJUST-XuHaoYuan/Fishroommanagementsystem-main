const auth = require("../../utils/customer-auth");
const media = require("../../utils/fish-media");
const { newMutationId } = require("../../utils/exchange-tickets");
const { numberText } = require("../../utils/points-cart");
const { getNavigationMetrics, returnToParent } = require("../../utils/navigation");

const form = () => ({ files: [], kind: "", species: "", symptoms: "", water: "", changes: "", expanded: false, urgent: false });
const privateState = () => ({
  ...form(), report: null, history: [], more: false, points: 0, pointsText: "", pending: "", member: false,
  waiting: false, working: false, submitting: false, message: "", problem: "", page: "form",
});
const validId = id => typeof id === "string" && /^[a-zA-Z0-9-]{24,64}$/.test(id);
const validNumber = n => Number.isSafeInteger(n) && n >= 0;
function balance(points) {
  if (!validNumber(points)) throw new Error("请刷新核对积分");
  return { points, pointsText: numberText(points) };
}
function dateLabel(value) {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return "";
  return new Date(date + 8 * 3600000).toISOString().slice(0, 16).replace("T", "  ").replace(/-/g, ".");
}
function offer(data) {
  const value = data?.offer;
  if (!value || !validNumber(value.price) || !value.price || value.price > 100000 || !validNumber(value.revision) ||
      typeof value.enabled !== "boolean" || value.provider !== "DeepSeek" ||
      value.consentVersion !== "fish-vision-20261231-v1") throw new Error("分析服务已更新，请重新打开小程序");
  return value;
}
function entries(data) {
  if (!Array.isArray(data.history) || data.history.some(row => !validId(row.id) || !validNumber(row.price) ||
      typeof row.species !== "string")) throw new Error("报告列表不完整，请刷新");
  return data.history.map(row => ({ id: row.id, price: row.price, species: row.species, date: dateLabel(row.createdAt) }));
}
function displayResult(item) {
  const report = item?.report;
  if (!validId(item?.id) || !validNumber(item.charged) || typeof report?.urgent !== "boolean" ||
      ![report.observations, report.possibilities, report.care, report.checks].every(list => Array.isArray(list) && list.length)) {
    throw new Error("报告暂未完整显示，请到分析记录查看");
  }
  return { ...report, id: item.id, species: item.species, date: dateLabel(item.createdAt), charged: item.charged };
}
const confirm = (title, content, confirmText) => new Promise(resolve => wx.showModal({
  title, content, confirmText, confirmColor: "#173665", cancelText: "取消",
  success: result => resolve(result.confirm === true), fail: () => resolve(false),
}));
function toTop() { wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }); }

Page({
  data: { ...privateState(), loading: true, offer: null, guidance: false, guest: false },
  onLoad() {
    this.updateNavigation();
    wx.hideShareMenu?.();
  },
  onResize() { this.updateNavigation(); },
  updateNavigation() { this.setData({ header: getNavigationMetrics(44) }); },
  onShow() {
    this.hidden = false;
    if (this.same && !this.same()) this.reset();
    if (this.sending || this.choosing || this.deleting) return;
    return this.load();
  },
  onHide() {
    this.hidden = true;
    this.read = null;
    if (this.data.report) this.resumeId = this.data.report.id;
    if (this.data.member) this.setData({ report: null, history: [], more: false });
    clearTimeout(this.timer);
  },
  onUnload() {
    this.onHide();
    this.gone = true;
    this.same = null;
    this.quote = null;
  },
  onBackTap() { returnToParent("pages/account/index"); },
  onPrivacy() { wx.navigateTo({ url: "/pages/privacy/index" }); },
  async onPullDownRefresh() {
    try { if (!this.sending && !this.choosing && !this.deleting) await this.load(); }
    finally { wx.stopPullDownRefresh(); }
  },
  reset() {
    clearTimeout(this.timer);
    this.resumeId = "";
    this.read = this.same = this.quote = this.sending = this.choosing = this.deleting = null;
    this.setData({ ...privateState(), loading: false, guest: false, offer: null });
  },
  async load() {
    if (this.hidden || this.gone) return;
    clearTimeout(this.timer);
    const read = this.read = {};
    const guard = auth.captureAnalysisSession();
    this.setData({ loading: true, problem: "" });
    try {
      let data;
      let guest = !guard;
      if (guard) {
        try { data = await auth.analysisStatus(); }
        catch (error) {
          if (![401, 403].includes(error.status) || this.read !== read) throw error;
          guest = true;
        }
      }
      if (guest) data = await auth.analysisOffer();
      if (this.read !== read) return;
      const current = offer(data);
      if (guest) {
        this.reset();
        this.setData({ offer: current, guest: true });
        return;
      }
      if (!guard() || typeof data.bindingKey !== "string" || !data.bindingKey) {
        throw new Error("会员信息已变化，请刷新");
      }
      const currentBalance = balance(data.points);
      const history = entries(data);
      if (this.quote && this.quote.bindingKey !== data.bindingKey) this.reset();
      this.same = guard;
      this.quote = { ...current, bindingKey: data.bindingKey };
      const pending = validId(data.pending) ? data.pending : this.data.pending;
      const resume = this.resumeId || this.data.report?.id;
      this.resumeId = "";
      this.setData({ offer: current, ...currentBalance, member: true, guest: false, loading: false,
        history, more: !!data.more, pending, waiting: false, working: false,
        ...(this.data.page === "report" ? { report: null, page: "history" } : {}) });
      if (pending) return this.check(pending);
      if (resume) return this.openReport(resume);
    } catch (error) {
      if (this.read !== read) return;
      if (this.same && !this.same()) this.reset();
      this.setData({ loading: false, problem: error.message || "分析服务无法连接，请重新加载", working: false });
    }
  },
  sessionOk() {
    if (this.gone) return false;
    if (this.same?.()) return true;
    this.reset();
    this.load();
    return false;
  },
  onRetry() { if (!this.sending && !this.deleting && !this.choosing) return this.load(); },
  onTab(event) {
    const page = event.currentTarget.dataset.page;
    if (this.sending || this.deleting || this.choosing || this.data.working || this.data.loading) return;
    if (!["form", "history"].includes(page)) return;
    this.resumeId = "";
    this.setData({ page, report: null, problem: "", message: "" });
    toTop();
    if (page === "history" && !this.data.pending) return this.load();
  },
  onGuidance() { this.setData({ guidance: !this.data.guidance }); },
  onExpand() { this.setData({ expanded: !this.data.expanded }); },
  onField(event) {
    if (this.sending || !this.data.member || !this.data.offer?.enabled || this.data.points < this.data.offer.price) return;
    const field = event.currentTarget.dataset.field;
    if (!["species", "symptoms", "water", "changes"].includes(field)) return;
    const value = event.detail.value;
    this.setData({ [field]: value, message: "", problem: "",
      ...(field === "symptoms" ? { urgent: /浮头|翻肚|失衡|急喘|呼吸急促|死亡|快速恶化/.test(value) } : {}) });
  },
  async onChoose(event) {
    if (this.sending || this.choosing || this.data.pending || !this.data.offer?.enabled ||
        !this.data.member || this.data.points < this.data.offer.price || !this.sessionOk()) return;
    const { kind } = event.currentTarget.dataset;
    if (kind !== "video" && kind !== "photo") return;
    const ticket = this.choosing = {};
    this.setData({ working: true, problem: "", message: "" });
    try {
      const files = await media.choose(kind, kind === "photo" && this.data.kind === "photo" ? this.data.files : []);
      if (this.choosing === ticket && this.sessionOk()) this.setData({ kind, files });
    } catch (error) {
      if (!error.cancelled && this.choosing === ticket && !this.gone) this.setData({ problem: error.message || "请重新选择影像" });
    } finally {
      if (!this.gone && this.choosing === ticket) {
        this.choosing = null;
        this.setData({ working: false });
      }
    }
  },
  onRemove(event) {
    if (this.sending || this.choosing) return;
    const files = this.data.files.filter((_, i) => i !== Number(event.currentTarget.dataset.index));
    this.setData({ files, kind: files.length ? this.data.kind : "", problem: "", message: "" });
  },
  onPreview(event) {
    if (this.sending || !this.sessionOk()) return;
    const current = Number(event.currentTarget.dataset.index);
    const sources = this.data.files.map(file => this.data.kind === "video"
      ? { url: file.path, type: "video", poster: file.poster } : { url: file.path, type: "image" });
    wx.previewMedia({ current, sources, fail: () => wx.showToast({ title: "预览失败，请重新选择", icon: "none" }) });
  },
  async onSubmit() {
    if (this.sending || this.choosing || this.data.pending || this.data.loading || this.data.working ||
        !this.data.member || !this.sessionOk() || !this.quote?.enabled) return;
    const { kind, files, species, symptoms, water, changes, points } = this.data;
    const { price, revision, consentVersion, bindingKey } = this.quote;
    const problem = points < price ? "可用积分不足" : !files.length ? "请先选择照片或视频"
      : symptoms.trim().length < 2 ? "请描述鱼只的异常表现" : "";
    if (problem) {
      wx.showToast({ title: problem, icon: "none" });
      this.setData({ problem });
      return;
    }
    const ticket = this.sending = {};
    this.setData({ problem: "", message: "" });
    let id = "";
    try {
      const agreed = await confirm("确认提交分析", `将${kind === "photo" ? files.length + " 张处理后的照片" : "视频抽帧"}和鱼况发送给 DeepSeek。成功生成报告扣 ${price} 积分，预计剩余 ${points - price} 分。资料不足或分析失败不扣分。`, "同意提交");
      if (!agreed || this.sending !== ticket || !this.sessionOk()) return;
      this.setData({ submitting: true });
      const encoded = await media.encode(files);
      if (this.sending !== ticket || !this.sessionOk()) return;
      id = newMutationId();
      const response = await auth.submitAnalysis({ requestId: id, kind, files: encoded, species, symptoms, water, changes,
        price, revision, consentVersion, consent: true, bindingKey });
      if (this.sending !== ticket || !this.sessionOk()) return;
      if (this.hidden) { this.setData({ pending: response.result?.id || id }); return; }
      this.present(response, id);
    } catch (error) {
      if (this.sending !== ticket || !this.sessionOk()) return;
      if (id && (!error.status || error.status >= 500)) {
        this.setData({ pending: id, message: "正在核对提交结果，请勿重复提交。" });
        if (!this.hidden) await this.check(id);
      } else if ([403, 409, 429].includes(error.status)) {
        await this.load();
        if (!this.gone && this.data.member && !this.data.pending && !this.data.report) { this.setData({ problem: error.message }); toTop(); }
      } else { this.setData({ problem: error.message || "上传失败，请重试" }); toTop(); }
    } finally {
      if (this.sending === ticket && !this.gone) {
        this.sending = null;
        this.setData({ submitting: false });
      }
    }
  },
  present(response, requestId) {
    const { result, points, repeated } = response;
    if (!result || !validId(result.id) || (!repeated && result.id !== requestId)) throw new Error("请刷新分析记录");
    if (result.status === "pending") {
      this.setData({ pending: result.id, waiting: true, message: "分析中，完成后可在记录中查看。" });
      this.schedule(result.id);
      return;
    }
    const currentBalance = balance(points);
    if (result.status === "completed") {
      this.setData({ ...form(), pending: "", waiting: false, ...currentBalance, page: "report", report: displayResult(result),
        message: repeated ? "相同内容已生成报告，未重复扣分。" : "", problem: "" });
      toTop();
      return;
    }
    const note = result.status === "insufficient" ? "暂时无法判断，未扣积分。" + result.message : "分析未完成，未扣积分。请稍后重试。";
    this.setData({ pending: "", waiting: false, ...currentBalance, page: "form", message: note, problem: "" });
    toTop();
  },
  schedule(id) {
    clearTimeout(this.timer);
    if (!this.hidden && !this.gone) this.timer = setTimeout(() => this.check(id), 4000);
  },
  async check(id) {
    if (!validId(id) || this.hidden || !this.sessionOk()) return;
    const read = this.read = {};
    this.setData({ waiting: true, problem: "" });
    try {
      const response = await auth.analysisStatus({ id });
      if (read !== this.read || !this.sessionOk()) return;
      if (response.bindingKey !== this.quote.bindingKey) { this.reset(); return this.load(); }
      this.present(response, id);
    } catch (error) {
      if (read !== this.read || !this.sessionOk()) return;
      const missing = [404, 410].includes(error.status);
      this.setData({ waiting: false, pending: missing ? "" : id, message: "",
        problem: missing ? "没有找到本次报告，请核对分析记录。" : "提交结果待确认，请刷新核对，暂勿重复提交。" });
    }
  },
  async onMore() {
    if (this.data.loading || this.data.working || !this.data.more || !this.sessionOk()) return;
    const read = this.read = {};
    this.setData({ working: true });
    try {
      const data = await auth.analysisStatus({ offset: this.data.history.length });
      if (read !== this.read || !this.sessionOk()) return;
      if (data.bindingKey !== this.quote.bindingKey) return this.load();
      const existing = new Set(this.data.history.map(row => row.id));
      this.setData({ history: this.data.history.concat(entries(data).filter(row => !existing.has(row.id))), more: !!data.more });
    } catch (error) {
      if (read === this.read) this.setData({ problem: error.message || "请重新加载" });
    } finally { if (read === this.read) this.setData({ working: false }); }
  },
  onHistory(event) { return this.openReport(event.currentTarget.dataset.id); },
  async openReport(id) {
    if (!validId(id) || this.data.working || this.data.loading || this.data.pending || !this.sessionOk()) return;
    this.setData({ working: true, problem: "", message: "" });
    const read = this.read = {};
    try {
      const data = await auth.analysisStatus({ id });
      if (read !== this.read || !this.sessionOk()) return;
      if (data.bindingKey !== this.quote.bindingKey) { this.reset(); return this.load(); }
      if (data.result?.id !== id) throw new Error("报告编号不符，请重新读取");
      this.setData({ report: displayResult(data.result), page: "report", ...balance(data.points) });
      toTop();
    } catch (error) {
      if (read === this.read) this.setData({ problem: error.message || "无法读取报告，请刷新" });
    } finally { if (read === this.read) this.setData({ working: false }); }
  },
  async onDelete() {
    if (this.deleting || !this.data.report || !this.sessionOk()) return;
    const requestId = this.data.report.id;
    const ticket = this.deleting = {};
    try {
      if (!await confirm("删除这份报告？", "报告删除后无法恢复，已扣积分不会退回。", "确认删除") ||
          this.deleting !== ticket || !this.sessionOk()) return;
      this.setData({ working: true });
      await auth.deleteAnalysis({ requestId, bindingKey: this.quote.bindingKey });
      if (this.deleting !== ticket || !this.sessionOk()) return;
      this.resumeId = "";
      this.setData({ report: null, page: "history", message: "已删除这份报告。" });
      await this.load();
    } catch (error) {
      if (!this.gone && this.deleting === ticket) this.setData({ problem: error.message || "请刷新核对删除结果" });
    } finally {
      if (!this.gone && this.deleting === ticket) { this.deleting = null; this.setData({ working: false }); }
    }
  },
});
