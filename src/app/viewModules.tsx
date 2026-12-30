import { Component, lazy, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type { ViewKey } from "./components/Layout";

// Load the current view in parallel with its authorized data. Keep the app
// shell and editor state mounted on network failures. Never auto-reload a tab
// which might still contain an unsaved form from before a release.
function UnavailableModule() {
  return (
    <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center gap-3 p-5 text-center">
      <p>页面资源加载失败，请检查网络或刷新获取最新版本。</p>
      <button type="button" className="rounded-md border bg-white px-4 py-2" onClick={() => window.location.reload()}>刷新页面</button>
    </div>
  );
}

// Remount with the existing site/view key. A single invalid legacy record
// must not take down navigation or silently retry a financial operation.
export class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center gap-3 p-5 text-center">
        <p>当前页面显示异常。请核对操作结果后再提交，也可以切换到其他页面。</p>
        <button type="button" className="rounded-md border bg-white px-4 py-2" onClick={() => window.location.reload()}>刷新页面</button>
      </div>
    );
  }
}

function viewModule<T extends ComponentType<any>>(load: () => Promise<T>) {
  let pending: Promise<{ default: ComponentType<ComponentProps<T>> }> | undefined;
  const preload = () => pending ??= load().then(component => ({ default: component }))
    .catch(() => ({ default: UnavailableModule }));
  return Object.assign(lazy(preload), { preload });
}

export const Dashboard = viewModule(() => import("./components/Dashboard").then(m => m.Dashboard));
export const StaffScheduleView = viewModule(() => import("./components/StaffScheduleView").then(m => m.StaffScheduleView));
export const MobileWorkbenchView = viewModule(() => import("./components/MobileWorkbenchView").then(m => m.MobileWorkbenchView));
export const SpeciesView = viewModule(() => import("./components/SpeciesView").then(m => m.SpeciesView));
export const ProductsView = viewModule(() => import("./components/ProductsView").then(m => m.ProductsView));
export const TankGroupsView = viewModule(() => import("./components/TankGroupsView").then(m => m.TankGroupsView));
export const BatchesView = viewModule(() => import("./components/BatchesView").then(m => m.BatchesView));
export const StockInView = viewModule(() => import("./components/StockInView").then(m => m.StockInView));
export const DailyView = viewModule(() => import("./components/DailyView").then(m => m.DailyView));
export const MaintenancePlansView = viewModule(() => import("./components/MaintenancePlansView").then(m => m.MaintenancePlansView));
export const LossRecordsView = viewModule(() => import("./components/LossRecordsView").then(m => m.LossRecordsView));
export const OrdersView = viewModule(() => import("./components/OrdersView").then(m => m.OrdersView));
export const CatalogManagementView = viewModule(() => import("./components/CatalogManagementView").then(m => m.CatalogManagementView));
export const CustomersView = viewModule(() => import("./components/CustomersView").then(m => m.CustomersView));
export const PointsShop = viewModule(() => import("./components/PointsShop").then(m => m.PointsShop));
export const FinanceView = viewModule(() => import("./components/FinanceView").then(m => m.FinanceView));
export const PersonnelAdminView = viewModule(() => import("./components/PersonnelAdminView").then(m => m.PersonnelAdminView));
export const OperationLogsView = viewModule(() => import("./components/OperationLogsView").then(m => m.OperationLogsView));
export const PersonalCenterView = viewModule(() => import("./components/PersonalCenterView").then(m => m.PersonalCenterView));
export const PublicCatalogPage = viewModule(() => import("./components/PublicCatalogPage").then(m => m.PublicCatalogPage));

const modules: Partial<Record<ViewKey, { preload(): Promise<unknown> }>> = {
  dashboard: Dashboard,
  staffSchedule: StaffScheduleView,
  workbench: MobileWorkbenchView,
  species: SpeciesView,
  products: ProductsView,
  tankGroups: TankGroupsView,
  batches: BatchesView,
  stockIn: StockInView,
  daily: DailyView,
  maintenancePlans: MaintenancePlansView,
  lossRecords: LossRecordsView,
  orders: OrdersView,
  catalogManagement: CatalogManagementView,
  customers: CustomersView,
  pointsShop: PointsShop,
  voucherWallet: PointsShop,
  finance: FinanceView,
  permissions: PersonnelAdminView,
  operationLogs: OperationLogsView,
  profile: PersonalCenterView,
  workbenchInventory: StockInView,
  workbenchSales: OrdersView,
};

export function preloadView(view: ViewKey, mobile: boolean) {
  if (mobile && view === "finance") return;
  if (mobile && view === "staffSchedule") return;
  if (!mobile && ["workbench", "workbenchInventory", "workbenchSales"].includes(view)) return;
  void modules[view]?.preload();
}
