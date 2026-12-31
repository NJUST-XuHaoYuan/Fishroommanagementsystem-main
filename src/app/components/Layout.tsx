import { ReactNode, useEffect, useState } from "react";
import brandLogo from "../../assets/marine-forest-logo.jpg";
import { useStore } from "../store";
import { authJsonHeaders, clearAuthSession } from "../utils/authSession";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "./ui/sheet";
import {
  Fish,
  PackageSearch,
  CalendarCheck,
  CalendarDays,
  HeartPulse,
  Boxes,
  ArchiveX,
  BookOpen,
  Package,
  Waves,
  ContactRound,
  MessagesSquare,
  Bot,
  type LucideIcon,
  ChevronRight,
  ChevronDown,
  LogOut,
  LayoutDashboard,
  ClipboardList,
  ShoppingBag,
  Store,
  Ticket,
  Cloud,
  CloudOff,
  Loader2,
  Users,
  ScrollText,
  Menu,
  UserCircle,
  MapPin,
  CircleDollarSign,
  WalletCards,
  Inbox,
  FlaskConical,
  ScanLine,
  Truck,
  Tags,
} from "lucide-react";
import { normalizeSiteId, siteName, visibleSitesForUser } from "../utils/sites";
import { AIAssistantPanel } from "./AIAssistantPanel";
import { NotificationNavBadge, useNotificationUnreadCount } from "./NotificationCenter";
import { usePermission } from "../utils/permissions";
import { canAccessDashboard, resolveDashboardView } from "../utils/dashboardAccess";
import { useIsMobile } from "./ui/use-mobile";

export type ViewKey =
  | "dashboard"
  | "workbench"
  | "workbenchSales"
  | "workbenchInventory"
  | "notifications"
  | "staffSchedule"
  | "species"
  | "products"
  | "tankGroups"
  | "batches"
  | "stockIn"
  | "daily"
  | "maintenancePlans"
  | "lossRecords"
  | "customers"
  | "pointsShop"
  | "voucherWallet"
  | "fishAnalysis"
  | "serviceTrial"
  | "orders"
  | "catalogManagement"
  | "finance"
  | "categorySettings"
  | "paymentMethods"
  | "shippingCarriers"
  | "waterQualitySettings"
  | "permissions"
  | "profile"
  | "operationLogs";

type NavItem = { key: ViewKey | "assistant"; icon: LucideIcon; label: string; adminOnly?: boolean };
type NavSection = { title: string; items: NavItem[] };

const NAV: NavSection[] = [
  {
    title: "品名管理",
    items: [
      { key: "species", icon: Fish, label: "物种管理" },
      { key: "products", icon: Package, label: "商品管理" },
    ],
  },
  {
    title: "库存管理",
    items: [
      { key: "tankGroups", icon: Waves, label: "缸组管理" },
      { key: "batches", icon: Boxes, label: "采购批次" },
      { key: "stockIn", icon: PackageSearch, label: "库存明细" },
    ],
  },
  {
    title: "维护管理",
    items: [
      { key: "daily", icon: HeartPulse, label: "日常管理" },
      { key: "maintenancePlans", icon: CalendarCheck, label: "维护计划" },
      { key: "lossRecords", icon: ArchiveX, label: "损耗记录" },
    ],
  },
  {
    title: "AI 中心",
    items: [
      { key: "serviceTrial", icon: MessagesSquare, label: "AI 客服试聊", adminOnly: true },
      { key: "fishAnalysis", icon: ScanLine, label: "AI 鱼病分析", adminOnly: true },
      { key: "assistant", icon: Bot, label: "AI 助手" },
    ],
  },
  {
    title: "销售管理",
    items: [
      { key: "customers", icon: ContactRound, label: "客户管理" },
      { key: "pointsShop", icon: Store, label: "积分商城" },
      { key: "voucherWallet", icon: Ticket, label: "抵扣券管理" },
      { key: "orders", icon: ShoppingBag, label: "订单管理" },
      { key: "catalogManagement", icon: BookOpen, label: "鱼单管理", adminOnly: true },
    ],
  },
  {
    title: "财务管理",
    items: [
      { key: "finance", icon: CircleDollarSign, label: "财务台账" },
    ],
  },
];

type Props = {
  view: ViewKey;
  setView: (v: ViewKey) => void;
  children: ReactNode;
  saveStatus: "idle" | "saving" | "saved" | "error";
};

function SaveStatus({ saveStatus }: { saveStatus: Props["saveStatus"] }) {
  return (
    <div role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {saveStatus === "saving" && (
        <>
          <Loader2 className="size-3.5 animate-spin" />
          <span>保存中…</span>
        </>
      )}
      {saveStatus === "saved" && (
        <>
          <Cloud className="size-3.5 text-emerald-500" />
          <span className="text-emerald-600">已保存</span>
        </>
      )}
      {saveStatus === "error" && (
        <>
          <CloudOff className="size-3.5 text-red-500" />
          <span className="text-red-500">保存失败</span>
        </>
      )}
    </div>
  );
}

function Brand() {
  return (
    <div className="fishroom-brand flex items-center gap-[12px] px-[16px]">
      <div className="fishroom-brand-mark size-12 shrink-0">
        <img src={brandLogo} alt="Marine Forest" className="size-full object-contain" />
      </div>
      <div className="min-w-0">
        <div className="truncate text-[16px] font-semibold text-foreground">海水鱼房</div>
        <div className="mt-0.5 text-xs text-muted-foreground">库存 · 维护 · 销售</div>
      </div>
    </div>
  );
}

export function Layout({ view, setView, children, saveStatus }: Props) {
  const { state, activeSiteId, setActiveSiteId, setState } = useStore();
  const financePermission = usePermission("finance");
  const isMobile = useIsMobile();
  const user = state.user!;
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const notificationUnreadCount = useNotificationUnreadCount(user.username);
  const sites = visibleSitesForUser(user, state);
  const activeSiteName = sites.find((site) => site.id === normalizeSiteId(activeSiteId))?.name ?? siteName(state, activeSiteId);
  const currentAccount = (state.personnel ?? []).find((person) => person.username === user.username);
  const canSeeFinance = financePermission.isAdmin ||
    financePermission.canCreate ||
    financePermission.canUpdate ||
    financePermission.canDelete;

  useEffect(() => {
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const root = document.documentElement;
    const visualViewport = window.visualViewport;
    let viewportFrame = 0;

    const updateViewportMetrics = () => {
      window.cancelAnimationFrame(viewportFrame);
      viewportFrame = window.requestAnimationFrame(() => {
        const viewportHeight = Math.max(1, visualViewport?.height ?? window.innerHeight);
        const viewportTop = Math.max(0, visualViewport?.offsetTop ?? 0);
        const viewportBottomGap = Math.max(0, window.innerHeight - viewportTop - viewportHeight);
        root.style.setProperty("--fishroom-viewport-height", `${Math.round(viewportHeight)}px`);
        root.style.setProperty("--fishroom-viewport-top", `${Math.round(viewportTop)}px`);
        root.style.setProperty("--fishroom-viewport-bottom-gap", `${Math.round(viewportBottomGap)}px`);
      });
    };

    window.scrollTo(0, 0);
    root.classList.add("fishroom-admin-shell");
    document.body.classList.add("fishroom-admin-shell");
    updateViewportMetrics();
    window.addEventListener("resize", updateViewportMetrics);
    window.addEventListener("orientationchange", updateViewportMetrics);
    visualViewport?.addEventListener("resize", updateViewportMetrics);
    visualViewport?.addEventListener("scroll", updateViewportMetrics);

    return () => {
      window.cancelAnimationFrame(viewportFrame);
      window.removeEventListener("resize", updateViewportMetrics);
      window.removeEventListener("orientationchange", updateViewportMetrics);
      visualViewport?.removeEventListener("resize", updateViewportMetrics);
      visualViewport?.removeEventListener("scroll", updateViewportMetrics);
      root.classList.remove("fishroom-admin-shell");
      root.style.removeProperty("--fishroom-viewport-height");
      root.style.removeProperty("--fishroom-viewport-top");
      root.style.removeProperty("--fishroom-viewport-bottom-gap");
      document.body.classList.remove("fishroom-admin-shell");
      window.scrollTo(scrollX, scrollY);
    };
  }, []);

  const isWorkbench = ["workbench", "workbenchSales", "workbenchInventory"].includes(view);

  const currentLabel =
    view === "dashboard"
      ? "首页"
      : isMobile && view === "workbenchSales"
        ? "订单管理"
      : isWorkbench
        ? "工作台"
      : view === "notifications"
        ? "站内信中心"
      : view === "staffSchedule"
        ? "排班与计划"
      : view === "profile"
        ? "个人中心"
      : view === "permissions"
        ? "人员与权限"
      : view === "categorySettings"
        ? "分类管理"
      : view === "operationLogs"
        ? "操作日志"
      : view === "paymentMethods"
        ? "付款方式管理"
      : view === "shippingCarriers"
        ? "订单与物流设置"
      : view === "waterQualitySettings"
        ? "水质参数管理"
      : NAV.flatMap((s) => s.items).find((i) => i.key === view)?.label ?? "";

  const currentSection =
    view === "dashboard"
      ? null
      : view === "notifications" || view === "staffSchedule"
        ? null
      : view === "profile"
        ? null
      : view === "permissions"
        ? "后台管理"
      : view === "categorySettings"
        ? "后台管理"
      : view === "operationLogs"
        ? "日志管理"
      : view === "paymentMethods"
        ? "后台管理"
      : view === "shippingCarriers"
        ? "后台管理"
      : view === "waterQualitySettings"
        ? "后台管理"
      : NAV.find((s) => s.items.some((i) => i.key === view))?.title;

  const navigate = (nextView: ViewKey) => {
    setView(resolveDashboardView(nextView, user));
    setMobileNavOpen(false);
  };

  const navButtonClass = (active: boolean) =>
    `fishroom-nav-button transition-colors${active ? " is-active" : ""}`;

  const renderNav = () => (
    <>
      <Brand />
      <nav aria-label="系统导航" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {canAccessDashboard(user) && (
          <button
            onClick={() => navigate("dashboard")}
            aria-current={view === "dashboard" ? "page" : undefined}
            className={navButtonClass(view === "dashboard")}
          >
            <LayoutDashboard className="size-4 shrink-0" />
            <span>{user?.role === "admin" ? "首页概览" : "首页 · 待办与提成"}</span>
          </button>
        )}
        {isMobile && <button
          onClick={() => navigate("workbench")}
          aria-current={isWorkbench ? "page" : undefined}
          className={navButtonClass(isWorkbench)}
        >
          <ClipboardList className="size-4 shrink-0" />
          <span>工作台</span>
        </button>}
        <button
          onClick={() => navigate("notifications")}
          aria-current={view === "notifications" ? "page" : undefined}
          className={navButtonClass(view === "notifications")}
        >
          <span className="flex min-w-0 items-center gap-[12px]">
            <Inbox className="size-4 shrink-0" />
            <span>站内信中心</span>
          </span>
          <NotificationNavBadge unreadCount={notificationUnreadCount} />
        </button>
        {!isMobile && <button
          onClick={() => navigate("staffSchedule")}
          aria-current={view === "staffSchedule" ? "page" : undefined}
          className={navButtonClass(view === "staffSchedule")}
        >
          <CalendarDays className="size-4 shrink-0" />
          <span>排班与计划</span>
        </button>}
        {NAV.filter((section) => section.title !== "财务管理" || (!isMobile && canSeeFinance)).map((section) => {
          return (
            <div key={section.title} className="fishroom-nav-section">
              <div className="fishroom-nav-title">{section.title}</div>
              {section.items.filter((item) =>
                (!item.adminOnly || user.role === "admin") && (item.key === "assistant" || resolveDashboardView(item.key, user) === item.key)
              ).map((item) => (
                <button
                  key={item.key}
                  onClick={() => {
                    if (item.key !== "assistant") return navigate(item.key);
                    setMobileNavOpen(false);
                    setAssistantOpen(true);
                  }}
                  aria-haspopup={item.key === "assistant" ? "dialog" : undefined}
                  aria-current={view === item.key ? "page" : undefined}
                  className={navButtonClass(view === item.key)}
                >
                  <item.icon />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          );
        })}
        {user.role === "admin" && (
          <>
            <div className="fishroom-nav-section">
              <div className="fishroom-nav-title">后台管理</div>
              <button
                onClick={() => navigate("categorySettings")}
                aria-current={view === "categorySettings" ? "page" : undefined}
                className={navButtonClass(view === "categorySettings")}
              >
                <Tags /><span>分类管理</span>
              </button>
              <button
                onClick={() => navigate("permissions")}
                aria-current={view === "permissions" ? "page" : undefined}
                className={navButtonClass(view === "permissions")}
              >
                <Users /><span>人员与权限</span>
              </button>
              <button
                onClick={() => navigate("paymentMethods")}
                aria-current={view === "paymentMethods" ? "page" : undefined}
                className={navButtonClass(view === "paymentMethods")}
              >
                <WalletCards /><span>付款方式管理</span>
              </button>
              <button
                onClick={() => navigate("shippingCarriers")}
                aria-current={view === "shippingCarriers" ? "page" : undefined}
                className={navButtonClass(view === "shippingCarriers")}
              >
                <Truck /><span>订单与物流设置</span>
              </button>
              <button
                onClick={() => navigate("waterQualitySettings")}
                aria-current={view === "waterQualitySettings" ? "page" : undefined}
                className={navButtonClass(view === "waterQualitySettings")}
              >
                <FlaskConical /><span>水质参数管理</span>
              </button>
            </div>
            <div className="fishroom-nav-section">
              <div className="fishroom-nav-title">日志管理</div>
              <button
                onClick={() => navigate("operationLogs")}
                aria-current={view === "operationLogs" ? "page" : undefined}
                className={navButtonClass(view === "operationLogs")}
              >
                <ScrollText /><span>操作日志</span>
              </button>
            </div>
          </>
        )}
      </nav>
      <div className="fishroom-sidebar-footer shrink-0 border-t bg-sidebar px-[16px] py-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 px-2">
            <div title={currentAccount?.name || user.username} className="max-w-[calc(100%-4.5rem)] truncate text-sm font-semibold">{currentAccount?.name || user.username}</div>
            {currentAccount?.name && currentAccount.name !== user.username && (
              <div className="order-last w-full truncate text-xs text-muted-foreground" title={user.username}>账号 {user.username}</div>
            )}
            <Badge variant="secondary" className="fishroom-status-pill w-fit text-xs">
              {user.role === "admin" ? "管理员" : user.role === "finance" ? "财务" : "店员"}
            </Badge>
          </div>
          <div className="flex items-center justify-between">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("profile")}
              className={`fishroom-sidebar-profile-action ${view === "profile" ? "is-active" : ""}`}
              title="个人中心"
              aria-label="个人中心"
            >
              <UserCircle className="size-3.5" />
              <span>个人中心</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void fetch("/api/auth/logout", { method: "POST", headers: authJsonHeaders() }).catch(() => undefined);
                clearAuthSession();
                setState((s) => ({ ...s, user: null }));
              }}
              className="text-muted-foreground hover:bg-red-50 hover:text-destructive"
              title="退出"
              aria-label="退出"
            >
              <LogOut className="size-4" />
              退出
            </Button>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="fishroom-app flex size-full min-h-0 overflow-hidden">
      <aside className="fishroom-sidebar hidden w-64 shrink-0 lg:flex lg:flex-col">
        {renderNav()}
      </aside>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-[84vw] max-w-[320px] gap-0 p-0">
          <SheetTitle className="sr-only">移动端菜单</SheetTitle>
          <SheetDescription className="sr-only">选择要打开的工作台或管理页面</SheetDescription>
          <div className="fishroom-sidebar flex h-full min-h-0 flex-col">
            {renderNav()}
          </div>
        </SheetContent>
      </Sheet>

      <main className="flex-1 flex min-h-0 min-w-0 flex-col overflow-hidden">
        <header className="fishroom-topbar sticky top-0 z-30 flex items-center justify-between gap-3 py-2 text-sm">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setMobileNavOpen(true)}
              className="fishroom-mobile-menu-trigger shrink-0 text-primary lg:hidden"
              title="打开菜单"
              aria-label="打开菜单"
            >
              <Menu className="size-5" />
            </Button>
            {isWorkbench ? (
              <div className="min-w-0 py-1">
                <h1 className="text-base font-semibold leading-6 text-foreground">工作台</h1>
              </div>
            ) : (
              <>
                <div className="min-w-0 lg:hidden">
                  {currentSection && (
                    <div className="truncate text-xs leading-4 text-muted-foreground">
                      {currentSection}
                    </div>
                  )}
                  <div className="truncate font-semibold text-foreground">{currentLabel}</div>
                </div>
                <div className="hidden items-center gap-2 text-base lg:flex">
                  {currentSection && (
                    <>
                      <span className="text-muted-foreground">{currentSection}</span>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </>
                  )}
                  <span className="font-semibold text-foreground">{currentLabel}</span>
                </div>
              </>
            )}
          </div>
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <div className="fishroom-mobile-save-status">
              <SaveStatus saveStatus={saveStatus} />
            </div>
            <AIAssistantPanel key={user.username} open={assistantOpen} onOpenChange={setAssistantOpen}
              showShortcut={view !== "catalogManagement"} />
            {view !== "staffSchedule" && <label className="fishroom-control relative flex max-w-[34vw] items-center gap-2 rounded-lg border px-3 text-sm text-muted-foreground">
              <MapPin className="size-4 shrink-0 text-primary" />
              <span className="hidden shrink-0 lg:inline">当前场地</span>
              <select
                value={normalizeSiteId(activeSiteId)}
                onChange={(event) => setActiveSiteId(event.target.value)}
                className="min-w-0 cursor-pointer appearance-none truncate bg-transparent py-2 pr-5 font-semibold text-foreground outline-none"
                title="切换当前场地"
                aria-label={`切换当前场地，当前为${activeSiteName}`}
              >
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>{site.name}</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 size-4" />
            </label>}
          </div>
        </header>
        <div
          className="fishroom-content min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
          data-testid="app-scroll-region"
          data-view={view}
        >
          {children}
        </div>
      </main>
    </div>
  );
}
