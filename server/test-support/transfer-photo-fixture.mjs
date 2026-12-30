import { deflateSync, crc32 } from "node:zlib";
import { stockTransferFixture } from "./stock-transfer-fixture.mjs";

// Small, valid, distinct photos for the real decoder. No network or customer data.
export function transferTestImage(number) {
  const integer = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
  const chunk = (key, data) => {
    const content = Buffer.concat([Buffer.from(key),data]);
    return Buffer.concat([integer(data.length),content,integer(crc32(content))]);
  };
  const width = 144, height = 104;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      pixels[i] = (number * 37 + x) % 256;
      pixels[i+1] = (y * 2 + number * 29) % 256;
      pixels[i+2] = (x + number * 10) % 256;
    }
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([integer(width),integer(height),Buffer.from([8,2,0,0,0])])),
    chunk("IDAT",deflateSync(pixels)),chunk("IEND",Buffer.alloc(0))]);
}

export function transferRoster(state) {
  Object.assign(state,stockTransferFixture().state);
  state.personnel.push({ ...state.personnel[1], id:"third", visibleSiteIds:["other"] });
  state.personnel.forEach((p,i) => { p.username = "member" + i; });
  state.sites.push({ id:"other", name:"第三场地" });
  state.tankGroups[1].name = "江阴测试缸";
  state.products[0].name = "火焰仙";
  state.products[1].name = "蓝吊";
  state.stock.push({ ...state.stock[1], id:"old", code:"LEGACY",
    tankTransfer:{ id:"legacy", status:"in_transit", issuedAt:new Date().toISOString(), issuedBy:"旧账号",
      fromSiteId:"nanjing",fromSubTankId:"tank-n",fromTankName:"南京测试缸 / N1", notes:"" } });
}
