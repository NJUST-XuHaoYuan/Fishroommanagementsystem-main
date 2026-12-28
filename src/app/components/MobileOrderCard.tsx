import type { ReactNode } from "react";
import { ChevronRight, CircleDollarSign, Ellipsis, FileText, HeartHandshake, MessageCircle, Trash2, Truck } from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";

export type OrderDetailTab = "info" | "cashier" | "logistics" | "care" | "followup";
type MobileOrderCardProps = {
  orderNo: string;
  date: string;
  amount: number;
  customer: string;
  owner: string;
  source: string;
  products: string[];
  codes: string[];
  planned?: string;
  today: string;
  tomorrow: string;
  active: boolean;
  status: ReactNode;
  selecting: boolean;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  onOpen: (tab: OrderDetailTab) => void;
  onCustomer?: () => void;
  onDelete?: () => void;
  deletionBlocked: boolean;
};

function summarizeProducts(names: string[]) {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  if (counts.size === 0) return "无在单商品";
  if (counts.size === 1) return names[0] + " · " + names.length + " 条";
  const items = [...counts].slice(0, 3).map(([name, count]) => count === 1 ? name : name + " × " + count);
  return items.join("、") + (counts.size > items.length ? " 等" : "") + " · 共 " + names.length + " 条";
}

export function MobileOrderCard(props: MobileOrderCardProps) {
  const { orderNo, customer, amount, planned, active, today, tomorrow, selecting, selected, onSelect, onOpen } = props;
  const schedule = planned === "到店自提" ? planned : planned === today ? "预计今天发货" : planned === tomorrow
    ? "预计明天发货" : planned ? "预计 " + planned + " 发货" : "发货日期未定";
  return (
    <article aria-label={orderNo} className="mo-card" data-chosen={selecting && selected}>
      <div className="mo-number">
        {selecting ? <label className="mo-check">
          <Checkbox checked={selected} onCheckedChange={v => onSelect(v === true)} aria-label={"选择订单 " + orderNo} />
          {orderNo}
        </label> : <span>{orderNo}</span>}
        <span>{props.source || "未设置来源"}</span>
        <time dateTime={props.date}>{props.date}</time>
      </div>
      <div className="mo-parties">
        <div>
          {props.onCustomer && !selecting
            ? <button type="button" className="mo-customer" onClick={props.onCustomer} aria-label={"查看客户 " + customer}>
              <span>{customer}</span><ChevronRight aria-hidden="true" />
            </button>
            : <strong>{customer}</strong>}
          <span>负责人　{props.owner}</span>
        </div>
        <div className="mo-amount">
          <strong>¥{amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
          <span>订单应收</span>
        </div>
      </div>
      <button type="button" className="mo-summary" aria-label={(selecting ? (selected ? "取消选择 " : "选中 ") : "查看订单 ") + orderNo}
        onClick={() => selecting ? onSelect(!selected) : onOpen("info")}>
        <span className="mo-goods">
          <span>{summarizeProducts(props.products)}</span>
          {active && <span data-today={planned === today}>{schedule}</span>}
        </span>
        {props.codes.length > 0 && <span className="mo-codes">
          鱼号 {props.codes.slice(0, 4).join("、")}{props.codes.length > 4 && " 等 " + props.codes.length + " 个"}
        </span>}
        {props.status}
      </button>
      {!selecting && <div className="mo-actions" role="group" aria-label={orderNo + " 操作"}>
        <button type="button" onClick={() => onOpen("info")}><FileText aria-hidden="true" />详情</button>
        <button type="button" onClick={() => onOpen("cashier")}><CircleDollarSign aria-hidden="true" />收银台</button>
        <button type="button" onClick={() => onOpen("logistics")}><Truck aria-hidden="true" />物流</button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger aria-label={orderNo + " 更多操作"}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={10} className="mo-more min-w-44">
            <DropdownMenuItem onSelect={() => onOpen("care")}><HeartHandshake />海森 Care</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpen("followup")}><MessageCircle />回访记录</DropdownMenuItem>
            {props.onDelete && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={props.deletionBlocked} onSelect={props.onDelete}>
                <Trash2 />{props.deletionBlocked ? "有资金流水，不能删除" : "删除订单"}
              </DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>}
    </article>
  );
}
