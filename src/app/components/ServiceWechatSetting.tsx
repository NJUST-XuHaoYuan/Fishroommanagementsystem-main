import { type FormEvent, useEffect, useState } from "react";
import { Loader2, MessageCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { getValidAuthSession } from "../utils/authSession";
import { requestServiceWechat, serviceNicknameError, serviceWechatError, type ServiceContact } from "../utils/serviceWechat";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

const emptyContact = { serviceWechatId: "", serviceNickname: "" };

export function ServiceWechatSetting({ username }: { username: string }) {
  const [saved, setSaved] = useState<ServiceContact | null>(null);
  const [draft, setDraft] = useState<ServiceContact>(emptyContact);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const hasId = Boolean(draft.serviceWechatId.trim());
  const clearing = !hasId && Boolean(saved?.serviceWechatId);
  const idError = serviceWechatError(draft.serviceWechatId);
  const nicknameError = hasId ? serviceNicknameError(draft.serviceNickname) : "";
  const changed = saved && (draft.serviceWechatId.trim() !== saved.serviceWechatId
    || (hasId && draft.serviceNickname.trim() !== saved.serviceNickname));
  const canSave = changed && !saving && !idError && !nicknameError;

  useEffect(() => {
    let active = true;
    const session = getValidAuthSession();
    const onStorage = () => {
      if (session?.token !== getValidAuthSession()?.token) {
        active = false;
        setSaved(null);
        setDraft(emptyContact);
        setError("登录状态已变更，请重新加载");
      }
    };
    window.addEventListener("storage", onStorage);
    setSaved(null);
    setDraft(emptyContact);
    setError("");
    requestServiceWechat(username).then(value => {
      if (!active) return;
      setSaved(value);
      setDraft(value);
    }).catch(e => {
      if (active) setError(e.message);
    });
    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
    };
  }, [username, retry]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      const value = await requestServiceWechat(username, clearing ? emptyContact : draft);
      setSaved(value);
      setDraft(value);
      toast.success(value.serviceWechatId ? "客服信息已保存" : "已恢复公共微信号，客服昵称已清空");
    } catch (e) {
      setError(e instanceof Error ? e.message : "客服信息保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="min-w-0 p-4 sm:p-5">
      <form aria-labelledby="service-contact-title" onSubmit={save}
        className="grid min-w-0 items-center gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(30rem,1.4fr)] xl:gap-6">
        <div>
          <h3 id="service-contact-title" className="flex items-center gap-2 text-base font-semibold">
            <MessageCircle className="size-5 text-[var(--fishroom-reef)]" aria-hidden="true" />专属客服
          </h3>
          <p id="service-wechat-hint" className="mt-1 text-sm leading-6 text-muted-foreground">
            你负责的已绑定会员可在小程序查看昵称和微信号。{hasId ? "昵称留空时只显示微信号。" : "未设置时显示公共微信 marineforest2024。"}
          </p>
        </div>
        <div className="grid min-w-0 gap-2">
          <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <div className="grid min-w-0 gap-2">
              <Label htmlFor="service-wechat">客服微信号</Label>
              <Input id="service-wechat" className="h-11" value={draft.serviceWechatId} disabled={saved === null || saving}
                autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                placeholder={saved !== null ? "填写客服微信号" : error ? "加载失败" : "正在加载…"}
                aria-invalid={Boolean(idError)} aria-describedby={idError || error ? "service-wechat-hint service-wechat-error" : "service-wechat-hint"}
                onChange={e => { setDraft({ ...draft, serviceWechatId: e.target.value }); setError(""); }} />
            </div>
            <div className="grid min-w-0 gap-2">
              <Label htmlFor="service-nickname">客服昵称<span className="font-normal text-muted-foreground">（选填）</span></Label>
              <Input id="service-nickname" className="h-11" value={hasId ? draft.serviceNickname : ""} disabled={!hasId || saving}
                autoComplete="off" placeholder={hasId ? "最多 16 个字符" : "请先填写客服微信号"}
                aria-invalid={Boolean(nicknameError)} aria-describedby={nicknameError || error ? "service-wechat-hint service-wechat-error" : "service-wechat-hint"}
                onChange={e => { setDraft({ ...draft, serviceNickname: e.target.value }); setError(""); }} />
            </div>
            {saved === null && error ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setRetry(n => n + 1)}>
                <RefreshCw aria-hidden="true" />重试
              </Button>
            ) : (
              <Button type="submit" className="min-h-11" disabled={!canSave}>
                {saving ? <><Loader2 className="animate-spin" aria-hidden="true" />保存中</> : clearing ? "恢复公共号" : "保存"}
              </Button>
            )}
          </div>
          {clearing && <p role="status" className="text-sm text-amber-800 dark:text-amber-300">恢复公共微信号后，已保存的客服昵称也会清空。</p>}
          {(idError || nicknameError || error) && <p id="service-wechat-error" role="alert" className="text-sm text-destructive">{idError || nicknameError || error}</p>}
        </div>
      </form>
    </Card>
  );
}
