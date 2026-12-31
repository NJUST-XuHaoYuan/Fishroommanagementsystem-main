import { Suspense, useEffect, useState } from "react";
import { LogOut, RefreshCw } from "lucide-react";
import { StoreContext, useStore, type Store } from "../store";
import { authJsonHeaders, clearAuthSession, getValidAuthSession } from "../utils/authSession";
import { StockInView } from "../viewModules";
import { LogoLoader } from "./LogoLoader";
import { Button } from "./ui/button";

type Inventory = Pick<Store, "sites" | "stock" | "tankGroups" | "products" | "species">;

export function InventoryOnlyPage({ emptyState }: { emptyState: Omit<Store, "user"> }) {
  const context = useStore();
  const { user } = context.state;
  const [data, setData] = useState<Inventory | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const personnelId = user?.account?.personnelId;

  function logout() {
    void fetch("/api/auth/logout", { method: "POST", headers: authJsonHeaders() }).catch(() => undefined);
    clearAuthSession();
    context.setState({ ...emptyState, user: null });
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(false);
    async function load() {
      const response = await fetch("/api/inventory/readonly", { headers: authJsonHeaders(), signal, cache: "no-store" });
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        if (getValidAuthSession()?.username === user?.username) clearAuthSession();
        context.setState({ ...emptyState, user: null });
        return;
      }
      if (!response.ok) throw new Error("Inventory unavailable");
      const result = await response.json();
      if (signal.aborted) return;
      if (!personnelId || result.personnelId !== personnelId || !result.inventory?.sites?.length) {
        throw new Error("Inventory scope mismatch");
      }
      setData(result.inventory);
    }
    void load().catch(() => {
      if (!signal.aborted) { setData(null); setError(true); }
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [personnelId, refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setRefresh(n => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const siteId = data?.sites.find(site => site.id === context.activeSiteId)?.id ?? data?.sites[0]?.id ?? "";
  return (
    <div className="h-dvh overflow-y-auto bg-background">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2 sm:px-6">
        <span className="mr-auto text-sm font-medium text-muted-foreground">库存只读</span>
        {data && (
          <select className="h-10 rounded-md border bg-card px-2 text-sm" aria-label="场地"
            value={siteId} onChange={event => context.setActiveSiteId(event.target.value)}>
            {data.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        )}
        <Button size="sm" variant="outline" disabled={loading} onClick={() => setRefresh(n => n + 1)}>
          <RefreshCw aria-hidden="true" />刷新
        </Button>
        <Button size="sm" variant="ghost" onClick={logout}><LogOut aria-hidden="true" />退出</Button>
      </header>
      <main className="p-3 sm:p-6" aria-busy={loading}>
        {error ? <p role="alert">库存暂时无法加载，请点击刷新。</p> : !data ? <LogoLoader label="正在加载库存…" /> : (
          <StoreContext.Provider value={{ ...context, activeSiteId: siteId, state: {
            ...emptyState, user, ...data,
            stock: data.stock.filter(item => item.siteId === siteId),
            tankGroups: data.tankGroups.filter(group => group.siteId === siteId),
          } }}>
            <Suspense fallback={<LogoLoader label="正在加载库存…" />}>
              <StockInView key={siteId} />
            </Suspense>
          </StoreContext.Provider>
        )}
      </main>
    </div>
  );
}
