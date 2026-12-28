import { ShoppingBag } from "lucide-react";
import { usePermission } from "../utils/permissions";
import { MobileMaintenanceWorkbench } from "./MobileMaintenanceWorkbench";
import { Button } from "./ui/button";

export function MobileWorkbenchView({ onOpenOrders }: { onOpenOrders?: () => void } = {}) {
  const orders = usePermission("orders");
  return (
    <section className="mx-auto w-full max-w-2xl">
      <MobileMaintenanceWorkbench
        headerAction={(orders.canCreate || orders.canUpdate || orders.canDelete) && onOpenOrders && (
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onOpenOrders}>
            <ShoppingBag aria-hidden="true" />订单管理
          </Button>
        )}
      />
    </section>
  );
}
