import { useEffect, useState } from "react";
import { MessageCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { loadServiceContacts, serviceWechatError, updateServiceContact, type ServiceContact } from "../utils/serviceWechat";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Input } from "./ui/input";

export function ServiceWechatDirectory({ username }: { username: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ServiceContact[] | null>(null);
  const [editing, setEditing] = useState<ServiceContact | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);
  const invalid = serviceWechatError(draft);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setRows(null);
    setEditing(null);
    setError("");
    loadServiceContacts(username).then(contacts => {
      if (current) setRows(contacts.sort((a, b) => Number(!!a.serviceWechatId) - Number(!!b.serviceWechatId)
        || a.name.localeCompare(b.name, "zh-CN")));
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [open, username, version]);

  function label(contact: ServiceContact) {
    return rows?.some(other => other.personnelId !== contact.personnelId && contact.name === other.name)
      ? `${contact.name}（${contact.personnelId.slice(-8)}）` : contact.name;
  }

  async function save() {
    if (!editing || saving || invalid || draft.trim() === editing.serviceWechatId) return;
    if (!confirmWrite("确认修改客服微信号？", draft.trim()
      ? `${label(editing)} 负责的会员将看到微信号 ${draft.trim()}。`
      : `清空后，${label(editing)} 负责的会员将通过公共微信联系。`)) return;
    setSaving(true);
    setError("");
    try {
      const serviceWechatId = await updateServiceContact(username, editing, draft);
      setRows(old => old?.map(row => row.personnelId === editing.personnelId ? { ...row, serviceWechatId } : row) ?? null);
      setEditing(null);
      toast.success("客服微信已更新");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存结果待确认，请刷新核对");
    } finally { setSaving(false); }
  }

  return <Dialog open={open} onOpenChange={next => {
    if (saving) return;
    if (!next) { setRows(null); setEditing(null); setError(""); setDraft(""); }
    setOpen(next);
  }}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-0">
        <MessageCircle className="size-4" aria-hidden="true" />客服微信
      </Button>
    </DialogTrigger>
    <DialogContent className="min-w-0 grid-cols-1 text-sm [overflow-wrap:anywhere]">
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>客服微信</DialogTitle>
        <DialogDescription>请填写确认可对外使用的微信号。保存后，该客服负责的会员可在小程序查看并复制。未设置时显示公共微信。</DialogDescription>
      </DialogHeader>
      {error && <div className="flex flex-wrap items-center gap-2">
        <span role="alert" className="text-destructive">{error}</span>
        <Button size="sm" variant="outline" onClick={() => setVersion(v => v + 1)} disabled={saving}>
          <RefreshCw aria-hidden="true" />刷新核对
        </Button>
      </div>}
      {!rows && !error && <p role="status">正在读取客服微信…</p>}
      {rows?.length === 0 && <p role="status">暂无可设置的在职客服。</p>}
      {rows && rows.length > 0 && <div className="max-h-[54dvh] min-w-0 divide-y overflow-y-auto overscroll-contain border-y">
        {rows.map(row => <div key={row.personnelId} className="grid min-w-0 gap-2 py-3">
          {editing === row ? <form className="grid min-w-0 gap-2" onSubmit={event => { event.preventDefault(); void save(); }}>
            <label htmlFor="published-contact" className="font-semibold">{label(row)} 的客服微信</label>
            <Input id="published-contact" className="h-11 min-w-0" value={draft} autoFocus disabled={saving}
              placeholder="输入微信号" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false}
              aria-invalid={Boolean(invalid)} onChange={e => { setDraft(e.target.value); setError(""); }} />
            {invalid && <span role="alert" className="text-destructive">{invalid}</span>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={saving} onClick={() => { setEditing(null); setError(""); }}>取消</Button>
              <Button type="submit" disabled={saving || !!invalid || draft.trim() === row.serviceWechatId}>
                {saving ? "保存中…" : draft.trim() ? "保存微信号" : "清空微信号"}
              </Button>
            </div>
          </form> : <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">{label(row)}</p>
              {row.serviceWechatId ? <p className="select-all text-muted-foreground">{row.serviceWechatId}</p>
                : <p className="text-amber-800">未设置</p>}
            </div>
            <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0" disabled={!!editing}
              aria-label={`设置${label(row)}的客服微信`} onClick={() => { setDraft(row.serviceWechatId); setEditing(row); }}>
              {row.serviceWechatId ? "修改" : "设置"}
            </Button>
          </div>}
        </div>)}
      </div>}
    </DialogContent>
  </Dialog>;
}
