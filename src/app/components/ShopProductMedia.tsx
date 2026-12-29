import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ImagePlus, Package, RefreshCw, Trash2 } from "lucide-react";
import { compressShopImage, loadShopImage, maxGallery, voucherArt, type ShopItem, type ShopSession } from "../utils/pointsShop";
import { Button } from "./ui/button";

export function ProductPhoto({ path, viewer, fit = false, alt = "" }: {
  path: string; viewer: ShopSession; fit?: boolean; alt?: string;
}) {
  const [image, setImage] = useState({ path: "", url: "" });
  const direct = path.startsWith("data:image/jpeg;base64,") || path.startsWith("/assets/vouchers-v1/");
  useEffect(() => {
    if (!path || direct) return;
    const controller = new AbortController();
    let url = "";
    loadShopImage(path, viewer, controller.signal).then(blob => {
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(blob);
        setImage({ path, url });
      }
    }).catch(() => { /* A missing photo must not block editing or removal. */ });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, viewer, direct]);
  const source = direct ? path : image.path === path ? image.url : "";
  return source
    ? <img src={source} alt={alt} className={fit ? "size-full object-contain" : "size-full object-cover"} />
    : <Package aria-hidden className="size-6 text-muted-foreground" />;
}

export type MediaEdit = { cover?: string; gallery?: string[] };

export function ShopProductMedia({ item, viewer, amounts, media, change, processing, setProcessing }: {
  item?: ShopItem; viewer: ShopSession; amounts: number[]; media: MediaEdit; change: (next: MediaEdit) => void;
  processing: boolean; setProcessing: (busy: boolean) => void;
}) {
  const coverInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [selected, select] = useState(0);
  const [error, setError] = useState("");
  const voucher = !!item?.voucherAmounts;
  const notes = [...amounts].sort((a, b) => b - a).map(voucherArt);
  const customCover = media.cover ?? (item?.imageUrl.startsWith("/api/") ? item.imageUrl : "");
  const cover = customCover || notes[0] || "";
  const custom = media.gallery ?? item?.galleryUrls?.filter(url => url.startsWith("/api/")) ?? [];
  const auto = voucher && !custom.length;
  const photos = auto ? notes.filter(url => url !== cover) : custom;
  const index = Math.min(selected, Math.max(0, photos.length - 1));

  function update(next: MediaEdit, at = index) {
    setError("");
    select(Math.max(0, at));
    change({ ...media, ...next });
  }

  function move(step: number) {
    const gallery = [...custom];
    const to = index + step;
    if (to < 0 || to >= gallery.length) return;
    [gallery[to], gallery[index]] = [gallery[index], gallery[to]];
    update({ gallery }, to);
  }

  async function pick(input: HTMLInputElement, mode: "cover" | "add" | "replace") {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || processing) return;
    if (mode === "add" && files.length + custom.length > maxGallery) {
      setError("还可添加 " + (maxGallery - custom.length) + " 张配图，请重新选择。");
      return;
    }
    setError("");
    setProcessing(true);
    try {
      // Decode one file at a time to keep memory bounded on phones.
      const added: string[] = [];
      for (const file of files) added.push(await compressShopImage(file));
      if (mode === "cover") return update({ cover: added[0] });
      const gallery = [...custom];
      const at = mode === "replace" ? index : gallery.length;
      gallery.splice(at, mode === "replace" ? 1 : 0, ...added);
      if (new Set(gallery).size !== gallery.length) throw new Error("选中了重复的配图，请重新选择。");
      update({ gallery }, at);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "照片处理失败，请重试。");
    } finally { setProcessing(false); }
  }

  const accept = "image/png,image/jpeg,image/webp";
  return <fieldset className="grid min-w-0 gap-x-6 gap-y-3 border-y py-4 sm:grid-cols-[8rem_minmax(0,1fr)]" disabled={processing}>
    <input hidden type="file" aria-label="选择商品主图" accept={accept} ref={coverInput} onChange={e => void pick(e.target, "cover")} />
    <input hidden type="file" aria-label="选择商品配图" multiple accept={accept} ref={addInput} onChange={e => void pick(e.target, "add")} />
    <input hidden type="file" aria-label="替换所选配图" accept={accept} ref={replaceInput} onChange={e => void pick(e.target, "replace")} />
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 sm:block">
      <div className="col-span-2 flex items-center gap-2 sm:mb-2 sm:min-h-8">
        <strong className="font-medium">商品主图</strong>
      </div>
      <div className="col-start-1 row-start-2">
        <button type="button" aria-label="选择主图文件" onClick={() => coverInput.current?.click()}
          className="grid aspect-square w-full place-items-center overflow-hidden rounded-md border bg-muted/40 text-muted-foreground hover:border-primary">
          {cover ? <ProductPhoto path={cover} viewer={viewer} fit={voucher} alt="商品主图" />
            : <span className="grid justify-items-center gap-1 text-xs"><ImagePlus className="size-5" />上传主图</span>}
        </button>
      </div>
      <div className="col-start-2 row-start-2 flex flex-wrap items-center gap-x-3 text-xs sm:mt-1">
        <button type="button" className="min-h-9 text-primary" onClick={() => coverInput.current?.click()}>{cover ? "更换主图" : "选择图片"}</button>
        {customCover && <button type="button" className="min-h-9 text-muted-foreground" aria-label={voucher ? "恢复默认主图" : "移除主图"} onClick={() => update({ cover: "" })}>{voucher ? "重置" : "移除"}</button>}
        <span className="w-full text-muted-foreground sm:hidden">商城列表与详情首图</span>
      </div>
    </div>
    <div className="min-w-0">
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-1">
        <strong className="font-medium">详情配图 <span className="ml-1 text-xs font-normal text-muted-foreground">{auto ? "随面额展示" : photos.length + " / " + maxGallery}</span></strong>
        <Button type="button" variant="outline" size="sm" disabled={custom.length >= maxGallery} onClick={() => addInput.current?.click()}>
          <ImagePlus aria-hidden />{auto ? "自定义配图" : "添加配图"}
        </Button>
      </div>
      {photos.length ? <div className={"grid gap-2 " + (auto && photos.length <= 6 ? "grid-cols-[repeat(3,minmax(0,1fr))]" : "grid-cols-[repeat(4,minmax(0,1fr))]")}>
        {photos.map((path, i) => <button type="button" key={path} aria-label={"配图 " + (i + 1)} disabled={auto} aria-pressed={!auto && i === index}
          onClick={() => select(i)} className={"relative grid aspect-square w-full place-items-center overflow-hidden rounded-md bg-muted/40 " +
            (auto ? "aspect-[2/1]! cursor-default" : i === index ? "ring-2 ring-primary ring-offset-1" : "border hover:border-primary")}>
          <ProductPhoto path={path} viewer={viewer} fit alt={"配图 " + (i + 1)} />
          {!auto && <span className="absolute top-0 left-0 rounded-br bg-black/60 px-1.5 py-0.5 text-[11px] tabular-nums text-white">{i + 1}</span>}
        </button>)}
      </div> : <button type="button" onClick={() => addInput.current?.click()}
        className="grid min-h-24 w-full place-items-center rounded-md border border-dashed text-xs text-muted-foreground hover:border-primary">
        可一次选择多张，主图后按顺序展示
      </button>}
      {custom.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-1">
        <Button type="button" size="icon" variant="ghost" aria-label="配图向前移动" title="前移" disabled={!index} onClick={() => move(-1)}><ArrowLeft /></Button>
        <Button type="button" size="icon" variant="ghost" aria-label="配图向后移动" title="后移" disabled={index === custom.length - 1} onClick={() => move(1)}><ArrowRight /></Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => replaceInput.current?.click()}><RefreshCw />替换</Button>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => update({ gallery: custom.filter((_, i) => i !== index) }, index - 1)}><Trash2 />移除</Button>
      </div>}
      {voucher && <p className="mt-2 text-xs leading-5 text-muted-foreground">自定义配图只用于商城。移除全部配图可恢复券面展示。</p>}
    </div>
    <p role="status" className="text-xs leading-5 text-muted-foreground sm:col-span-2">{processing ? "正在压缩图片，请稍候…" : "主图建议使用方图。每张限 15 MB，支持 JPG、PNG、WebP，上传时自动压缩。"}</p>
    {error && <p role="alert" className="text-destructive sm:col-span-2">{error}</p>}
  </fieldset>;
}
