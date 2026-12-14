export type MembershipApplication = {
  id: string;
  reference: string;
  name: string;
  existingCustomer: boolean | null;
  createdAt: string;
  matchCount: number;
};

const matchLabels = { phone: "手机号", wechat: "微信号", name: "昵称", address: "收货地址" };

export type MembershipRecommendation = {
  customerId: string;
  fields: (keyof typeof matchLabels)[];
  bound: boolean;
};

export type ApplicationDetail = MembershipApplication & {
  phone: string;
  wechat: string;
  address: string;
  matches: MembershipRecommendation[];
};

export function readApplicationDetail(rows: unknown, selected: Pick<MembershipApplication, "id" | "reference">): ApplicationDetail {
  const item = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  // An applicant may resubmit under the same account. Only the exact pending
  // reference that was opened may reveal contact details or enable review.
  if (!item || item.id !== selected.id || item.reference !== selected.reference) {
    throw new Error("申请已处理或有变化，请返回列表重新核对。");
  }
  const ids = new Set<string>();
  if (![item.name, item.phone, item.wechat, item.address].every(value => typeof value === "string")
    || !Array.isArray(item.matches) || !item.matches.every((match: MembershipRecommendation) => {
      if (!match || typeof match.customerId !== "string" || !match.customerId || ids.has(match.customerId)
        || typeof match.bound !== "boolean" || !Array.isArray(match.fields)
        || !match.fields.every(field => Object.hasOwn(matchLabels, field))
        || !match.fields.some(field => field === "phone" || field === "wechat")) return false;
      ids.add(match.customerId);
      return true;
    })) {
    throw new Error("申请资料不完整，请重新加载。");
  }
  return item;
}

export function matchReason(match: MembershipRecommendation) {
  return match.fields.map(field => matchLabels[field]).join("、") + "一致";
}

export function MembershipApplicationDetail({ application }: { application: ApplicationDetail }) {
  const { name, reference, phone, wechat, address, matches } = application;
  const splitContacts = matches.some(match => match.fields.includes("phone"))
    && matches.some(match => match.fields.includes("wechat"))
    && !matches.some(match => match.fields.includes("phone") && match.fields.includes("wechat"));
  return (
    <div className="min-w-0 space-y-2">
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 rounded-md border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">申请昵称</dt>
          <dd className="font-semibold">{name}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">申请编号</dt>
          <dd className="font-mono font-medium">{reference}</dd>
        </div>
        {phone || wechat || address ? <>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">手机号</dt>
            <dd className="tabular-nums">{phone || "未填写"}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">微信号</dt>
            <dd>{wechat || "未填写"}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs text-muted-foreground">收货地址</dt>
            <dd>{address || "未填写"}</dd>
          </div>
        </> : <div className="col-span-2 text-xs text-muted-foreground">
          <dt className="sr-only">联系方式</dt><dd>旧版申请未填写联系方式，请向客户核实。</dd>
        </div>}
      </dl>
      {matches.length > 1 && (
        <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-300">
          {splitContacts ? "手机号和微信号分别匹配不同档案，请先核实本人身份。" : "有多份档案匹配，请核对原联系方式和申请编号。"}
        </p>
      )}
      {matches.length === 0 && (phone || wechat) && (
        <p role="status" className="text-xs text-muted-foreground">手机号和微信号均未匹配到档案，可继续手动查找。</p>
      )}
    </div>
  );
}
