import { useState } from "react";
import { ClipboardList, Truck } from "lucide-react";
import { usePermission } from "../utils/permissions";
import { MobileMaintenanceWorkbench } from "./MobileMaintenanceWorkbench";
import { MobileShippingWorkbench } from "./MobileShippingWorkbench";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

export function MobileWorkbenchView() {
  const daily = usePermission("daily");
  const orders = usePermission("orders");
  const canMaintain = daily.canCreate || daily.canUpdate || daily.canDelete;
  const canShip = orders.canUpdate;
  const [selected, setSelected] = useState(canMaintain || !canShip ? "maintenance" : "shipping");
  const current = selected === "shipping" && !canShip ? "maintenance" : selected;
  return <Tabs value={current} onValueChange={setSelected} className="mx-auto w-full max-w-2xl">
    {canShip && <TabsList aria-label="工作台类型" className="mb-4 grid h-auto w-full grid-cols-2 p-1">
      <TabsTrigger value="maintenance" className="min-h-[44px] gap-2"><ClipboardList className="size-4" />维护</TabsTrigger>
      <TabsTrigger value="shipping" className="min-h-[44px] gap-2"><Truck className="size-4" />发货</TabsTrigger>
    </TabsList>}
    <TabsContent value="maintenance" className="mt-0"><MobileMaintenanceWorkbench /></TabsContent>
    {canShip && <TabsContent value="shipping" className="mt-0"><MobileShippingWorkbench /></TabsContent>}
  </Tabs>;
}
