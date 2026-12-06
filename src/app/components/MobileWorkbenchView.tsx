import { ShoppingBag } from "lucide-react";
import { usePermission } from "../utils/permissions";
import { MobileMaintenanceWorkbench } from "./MobileMaintenanceWorkbench";
import { Button } from "./ui/button";

export function MobileWorkbenchView({ onOpenOrders }: { onOpenOrders?: () => void } = {}) {
  const orders = usePermission("orders");
  return <section className="mx-auto w-full max-w-2xl space-y-4">
    {orders.canCreate && onOpenOrders && <div className="flex justify-end"><Button type="button" variant="outline" className="min-h-[44px]" onClick={onOpenOrders}><ShoppingBag className="size-4" />订单建单</Button></div>}
    <MobileMaintenanceWorkbench />
  </section>;
}
