import { useEffect, useMemo, useState } from "react";
import {
  normalizePaymentMethodSettings,
  PAYMENT_CHANNEL_OPTIONS,
  paymentChannelLabel,
  PaymentMethodSetting,
  uid,
  useStore,
} from "../store";
import { confirmWrite } from "../utils/writeConfirm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Switch } from "./ui/switch";
import { Plus, Save, Trash2, WalletCards } from "lucide-react";
import { toast } from "sonner";

function copyMethods(methods: PaymentMethodSetting[]): PaymentMethodSetting[] {
  return methods.map((method) => ({ ...method }));
}

export function PaymentMethodsView() {
  const { state, saveStateTransform } = useStore();
  const savedMethods = useMemo(
    () => normalizePaymentMethodSettings(state.systemSettings),
    [state.systemSettings]
  );
  const [draft, setDraft] = useState<PaymentMethodSetting[]>(() => copyMethods(savedMethods));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(copyMethods(savedMethods));
  }, [savedMethods]);

  const changed = JSON.stringify(draft) !== JSON.stringify(savedMethods);

  const updateMethod = (id: string, patch: Partial<PaymentMethodSetting>) => {
    setDraft((current) => current.map((method) =>
      method.id === id ? { ...method, ...patch } : method
    ));
  };

  const addMethod = () => {
    setDraft((current) => [...current, {
      id: `pm-${uid()}`,
      name: "",
      channel: "wechat",
      account: "",
      enabled: false,
    }]);
  };

  const removeMethod = (id: string) => {
    setDraft((current) => current.filter((method) => method.id !== id));
  };

  const save = async () => {
    if (state.user?.role !== "admin" || saving) return;
    const normalized = draft.map((method) => ({
      ...method,
      name: method.name.trim(),
      account: method.account.trim(),
    }));
    const unnamed = normalized.find((method) => !method.name);
    if (unnamed) return toast.error("请填写付款方式名称");
    const duplicateName = normalized.find((method, index) =>
      normalized.findIndex((candidate) => candidate.name.toLowerCase() === method.name.toLowerCase()) !== index
    );
    if (duplicateName) return toast.error(`付款方式名称不能重复：${duplicateName.name}`);
    const invalid = normalized.find((method) => method.enabled && !method.account);
    if (invalid) return toast.error(`请配置${paymentChannelLabel(invalid.channel)}收款账户`);
    if (!normalized.some((method) => method.enabled)) return toast.error("请至少启用一种付款方式");
    if (!confirmWrite("修改", "保存付款方式和默认收款账户配置。")) return;
    setSaving(true);
    const ok = await saveStateTransform((latest) => ({
      ...latest,
      systemSettings: {
        ...latest.systemSettings,
        paymentMethods: normalized,
      },
    }));
    setSaving(false);
    if (!ok) return toast.error("付款方式配置保存失败，请重试");
    setDraft(copyMethods(normalized));
    toast.success("付款方式配置已保存");
  };

  if (state.user?.role !== "admin") {
    return <div className="p-6 text-sm text-muted-foreground">当前账户无权访问付款方式管理。</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col p-0">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-background sm:sticky sm:top-0 sm:z-10 sm:py-2">
          <div>
            <div className="flex items-center gap-2">
              <WalletCards className="size-5 text-primary" />
              <h1 className="fishroom-page-title">付款方式管理</h1>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">同一渠道可配置多个收款账户，每个账户对应一条付款方式</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={addMethod} disabled={saving}>
              <Plus className="size-4" />
              新增付款方式
            </Button>
            {changed && !saving && <span role="status" className="order-last text-xs font-medium text-amber-800 sm:order-first">有修改未保存</span>}
            <Button onClick={() => void save()} disabled={!changed || saving}>
              <Save className="size-4" />
              {saving ? "保存中..." : "保存配置"}
            </Button>
          </div>
        </div>

        <div className="hidden overflow-hidden rounded-xl border bg-card sm:block">
          <table className="w-full table-fixed text-sm">
            <thead className="bg-muted/50 text-left text-foreground">
              <tr>
                <th className="w-[22%] px-4 py-3 font-semibold">付款方式名称</th>
                <th className="w-[18%] px-4 py-3 font-semibold">资金渠道</th>
                <th className="px-4 py-3 font-semibold">收款账户</th>
                <th className="w-32 px-3 py-3 text-center font-semibold">启用状态</th>
                <th className="w-20 px-4 py-3 text-center font-semibold">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {draft.map((method) => (
                <tr key={method.id}>
                  <td className="px-4 py-3">
                    <Input
                      aria-label="付款方式名称"
                      value={method.name}
                      onChange={(event) => updateMethod(method.id, { name: event.target.value })}
                      placeholder="例如：微信南京店"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <Select
                      value={method.channel}
                      onValueChange={(channel) => updateMethod(method.id, { channel: channel as PaymentMethodSetting["channel"] })}
                    >
                      <SelectTrigger aria-label="资金渠道"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {PAYMENT_CHANNEL_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-4 py-3">
                    <Input
                      aria-label="收款账户"
                      value={method.account}
                      onChange={(event) => updateMethod(method.id, { account: event.target.value })}
                      placeholder="账户名称或银行卡尾号"
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <div className="flex items-center justify-center gap-2">
                      <Switch
                        checked={method.enabled}
                        onCheckedChange={(enabled) => updateMethod(method.id, { enabled })}
                        aria-label={`${method.name || paymentChannelLabel(method.channel)}付款方式`}
                      />
                      <span className={method.enabled ? "text-xs font-medium text-primary" : "text-xs text-muted-foreground"}>{method.enabled ? "启用" : "停用"}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeMethod(method.id)}
                      disabled={draft.length <= 1 || saving}
                      title="删除付款方式"
                    >
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="divide-y overflow-hidden rounded-xl border bg-card sm:hidden">
          {draft.map((method) => (
            <div key={method.id} className="grid gap-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <Input
                  aria-label="付款方式名称"
                  value={method.name}
                  onChange={(event) => updateMethod(method.id, { name: event.target.value })}
                  placeholder="付款方式名称"
                  className="min-w-0 flex-1"
                />
                <span className="text-xs text-muted-foreground">{method.enabled ? "已启用" : "已停用"}</span>
                <Switch
                  checked={method.enabled}
                  onCheckedChange={(enabled) => updateMethod(method.id, { enabled })}
                  aria-label={`${method.name || paymentChannelLabel(method.channel)}付款方式`}
                />
              </div>
              <div className="grid gap-1.5">
                <span className="text-xs text-muted-foreground">资金渠道</span>
                <Select
                  value={method.channel}
                  onValueChange={(channel) => updateMethod(method.id, { channel: channel as PaymentMethodSetting["channel"] })}
                >
                  <SelectTrigger aria-label="资金渠道"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_CHANNEL_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <label className="grid gap-1.5 text-xs text-muted-foreground">
                收款账户
                <Input
                  className="text-foreground"
                  value={method.account}
                  onChange={(event) => updateMethod(method.id, { account: event.target.value })}
                  placeholder="账户名称或银行卡尾号"
                />
              </label>
              <Button
                type="button"
                variant="outline"
                onClick={() => removeMethod(method.id)}
                disabled={draft.length <= 1 || saving}
              >
                <Trash2 className="size-4 text-destructive" />
                删除付款方式
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
