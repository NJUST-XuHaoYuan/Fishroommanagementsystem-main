import { useMemo, useState } from "react";
import { useStore } from "../store";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Search } from "lucide-react";

export function OperationLogsView() {
  const { state } = useStore();
  const [q, setQ] = useState("");
  const [module, setModule] = useState("all");

  if (state.user?.role !== "admin") {
    return (
      <div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
        当前账户没有操作日志查看权限。
      </div>
    );
  }

  const modules = useMemo(
    () => Array.from(new Set((state.operationLogs ?? []).map((log) => log.module))).filter(Boolean),
    [state.operationLogs]
  );

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (state.operationLogs ?? []).filter((log) => {
      if (module !== "all" && log.module !== module) return false;
      if (!term) return true;
      return [log.time, log.operator, log.module, log.action, log.detail]
        .some((v) => String(v ?? "").toLowerCase().includes(term));
    });
  }, [module, q, state.operationLogs]);

  return (
    <div className="fr-stack">
      <div className="fr-page-head">
        <h2>操作日志</h2>
        <p className="text-sm text-muted-foreground">{filtered.length > 100 ? `共 ${filtered.length} 条，显示最新 100 条` : `共 ${filtered.length} 条记录`}</p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1 sm:max-w-lg">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索操作人、时间、模块或操作内容" aria-label="搜索操作日志" className="pl-9" />
        </div>
        <Select value={module} onValueChange={setModule}>
          <SelectTrigger aria-label="按模块筛选" className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部模块</SelectItem>
            {modules.map((m) => (
              <SelectItem key={m} value={m}>{m}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Card className="fishroom-table-shell overflow-hidden">
        <table className="block w-full md:table">
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr>
              <th className="whitespace-nowrap px-4 py-3 text-left text-xs">时间</th>
              <th className="whitespace-nowrap px-4 py-3 text-left text-xs">操作人</th>
              <th className="whitespace-nowrap px-4 py-3 text-left text-xs">模块</th>
              <th className="whitespace-nowrap px-4 py-3 text-left text-xs">操作</th>
              <th className="whitespace-nowrap px-4 py-3 text-left text-xs">详情</th>
            </tr>
          </thead>
          <tbody className="block md:table-row-group">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-sm text-muted-foreground">{q || module !== "all" ? "没有匹配的操作日志" : "暂无操作日志"}</td>
              </tr>
            ) : (
              filtered.slice(0, 100).map((log) => (
                <tr key={log.id} className="flex flex-wrap items-center gap-2 border-t p-4 text-sm first:border-t-0 md:table-row md:p-0">
                  <td className="order-3 w-full whitespace-nowrap text-xs text-muted-foreground md:w-auto md:px-4 md:py-3">{new Date(log.time).toLocaleString()}</td>
                  <td className="break-all font-semibold md:px-4 md:py-3">{log.operator}</td>
                  <td className="whitespace-nowrap text-muted-foreground md:px-4 md:py-3">{log.module}</td>
                  <td className="font-medium text-primary md:px-4 md:py-3">{log.action}</td>
                  <td className="order-4 w-full break-words leading-relaxed text-secondary-foreground md:w-auto md:max-w-md md:px-4 md:py-3">{log.detail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Card>
      {filtered.length > 100 && (
        <div className="text-xs text-muted-foreground">已显示最新 100 条，共 {filtered.length} 条匹配记录。</div>
      )}
    </div>
  );
}
