import { type FormEvent, useEffect, useState } from "react";
import { Loader2, MessageCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { requestServiceWechat, serviceWechatError } from "../utils/serviceWechat";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function ServiceWechatSetting({ username }: { username: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const invalid = serviceWechatError(draft);
  const canSave = saved !== null && draft.trim() !== saved && !saving && !invalid;

  useEffect(() => {
    let active = true;
    setError("");
    requestServiceWechat(username).then(value => {
      if (!active) return;
      setSaved(value);
      setDraft(value);
    }).catch(e => {
      if (active) setError(e.message);
    });
    return () => { active = false; };
  }, [username, retry]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      const value = await requestServiceWechat(username, draft, saved ?? undefined);
      setSaved(value);
      setDraft(value);
      toast.success(value ? "客服微信号已保存" : "已恢复公共微信号");
    } catch (e) {
      setError(e instanceof Error ? e.message : "客服微信号保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="gap-3 p-4 sm:p-5">
      <form aria-labelledby="service-wechat-label" onSubmit={save} className="grid min-w-0 items-center gap-3 lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-6">
        <div>
          <Label id="service-wechat-label" htmlFor="service-wechat" className="text-base font-semibold">
            <MessageCircle className="size-5 text-primary" aria-hidden="true" />客服微信号
          </Label>
          <p id="service-wechat-hint" className="mt-1 text-sm leading-6 text-muted-foreground">
            你负责的会员可在小程序看到你的姓名，并复制这里填写的微信号。此处与管理员的客服微信设置同步。留空时显示公共微信，内部档案微信不会公开。
          </p>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Input id="service-wechat" className="h-11" value={draft} disabled={saved === null || saving}
              autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              placeholder={saved !== null ? "填写客服微信号" : error ? "加载失败" : "正在加载…"}
              aria-invalid={Boolean(invalid)} aria-describedby={invalid || error ? "service-wechat-hint service-wechat-error" : "service-wechat-hint"}
              onChange={e => { setDraft(e.target.value); setError(""); }} />
            {error ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={() => { setSaved(null); setRetry(n => n + 1); }}>
                <RefreshCw aria-hidden="true" />{saved === null ? "重试" : "刷新核对"}
              </Button>
            ) : (
              <Button type="submit" className="min-h-11" disabled={!canSave}>
                {saving ? <><Loader2 className="animate-spin" aria-hidden="true" />保存中</> : saved && !draft.trim() ? "恢复公共号" : "保存微信号"}
              </Button>
            )}
          </div>
          {(invalid || error) && <p id="service-wechat-error" role="alert" className="text-sm text-destructive">{invalid || error}</p>}
        </div>
      </form>
    </Card>
  );
}
