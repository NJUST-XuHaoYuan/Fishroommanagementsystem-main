import { useEffect, useRef, useState } from "react";
import { authJsonHeaders } from "./authSession";
import { captureNewCustomerSession, isNewCustomerSessionCurrent } from "./newCustomerEvidence";

export const tagOptions = {
  stage: { unknown:"阶段未标", juvenile:"幼鱼", subadult:"亚成体", adult:"成鱼" },
  sex: { unknown:"性别未标", female:"雌性", male:"雄性" },
  view: { unknown:"角度未标", side:"侧面", front:"正面", oblique:"斜侧", detail:"局部" },
  lighting: { unknown:"灯光未标", white:"白光", blue:"蓝光" },
} as const;
export type Tags = { [K in keyof typeof tagOptions]: keyof (typeof tagOptions)[K] };
export const tagNames = { stage:"阶段", sex:"性别", view:"角度", lighting:"灯光" };
export const tagKeys = Object.keys(tagNames) as (keyof Tags)[];
export const emptyTags: Tags = { stage:"unknown",sex:"unknown",view:"unknown",lighting:"unknown" };
export function describeTags(tags:Tags) {
  return tagKeys.filter(k=>tags[k]!=="unknown").map(k=>
    (tagOptions[k] as Record<string,string>)[tags[k]]).join(" · ") || "未标注";
}
export type GallerySpecies = {
  id:string; name:string; scientific:string; aliases:string[]; family:string; binding:string;
};
export type Photo = { photoId:string; frame:string; traits?:string; tags:Tags; revision:number; primary:boolean };
export type GalleryPage = {
  species:GallerySpecies; total:number; unfiltered:number; pageSize:number; items:Photo[];
  counts:Partial<Record<keyof Tags,Record<string,number>>>;
};
export type Match = { species:GallerySpecies; frame:string | null; traits:string; tags:Tags; weak:boolean; count:number; support:number };
export type Matches = { items:Match[]; compared:number; speciesCount:number; frameCount:number; families:string[]; reviewFirst:boolean };
export type Crop = { x:number; y:number; width:number; height:number };
export const asImage = (frame:string) => "data:image/jpeg;base64," + frame;
export const photoAccept = "image/jpeg,image/png,image/webp";
export const message = (e:unknown) => e instanceof Error ? e.message : "操作未完成，请稍后重试";

export function useGalleryApi(onLostAccess?:()=>void) {
  const [session] = useState(captureNewCustomerSession);
  const current = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(()=>{
    alive.current=true;
    return ()=>{ alive.current=false; current.current?.abort(); };
  },[]);
  function valid() { return alive.current && isNewCustomerSessionCurrent(session); }
  async function post<T>(data:Record<string,unknown>):Promise<T> {
    if (!valid()) throw Error("登录已变化，请重新打开图库");
    current.current?.abort();
    const ctl = new AbortController();
    current.current = ctl;
    const timeout = window.setTimeout(()=>ctl.abort(),75000);
    try {
      const response = await fetch("/api/fish-gallery", {
        method:"POST", credentials:"same-origin", cache:"no-store", redirect:"error",
        headers:authJsonHeaders(), body:JSON.stringify(data), signal:ctl.signal,
      });
      const body = await response.json().catch(()=>null);
      if (!valid() || current.current !== ctl) throw Error("登录或查询已变化");
      if ([401,403].includes(response.status)) onLostAccess?.();
      if (!response.ok || !body?.ok) throw Error(body?.error || "图库暂不可用，请稍后重试");
      return body;
    } finally {
      window.clearTimeout(timeout);
      if (current.current === ctl) current.current = null;
    }
  }
  return { post,valid };
}

// Only the selected pixels leave the browser. No filename, EXIF, audio or
// original video is transmitted. The server validates and re-encodes again.
export function extractPhoto(source:HTMLImageElement|HTMLVideoElement, crop?:Crop|null) {
  const video = source instanceof HTMLVideoElement;
  const w = video ? source.videoWidth : source.naturalWidth;
  const h = video ? source.videoHeight : source.naturalHeight;
  if (!w || !h || (video && (source.readyState < 2 || source.seeking))) throw Error("画面还在加载，请稍候");
  const {x,y,width,height}=crop || {x:0,y:0,width:1,height:1};
  const sw = Math.round(w*width), sh = Math.round(h*height);
  const scale = Math.min(1,1280/Math.max(sw,sh));
  if (Math.min(sw,sh)*scale < 96) throw Error("选区太小，请把鱼头、身体和尾鳍都框进来，短边至少 96 像素");
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw*scale);
  canvas.height = Math.round(sh*scale);
  const pen = canvas.getContext("2d");
  if (!pen) throw Error("浏览器暂时不能截取画面");
  pen.drawImage(source,Math.round(w*x),Math.round(h*y),sw,sh,0,0,canvas.width,canvas.height);
  const jpeg = canvas.toDataURL("image/jpeg",0.92);
  if (!jpeg.startsWith(asImage(""))) throw Error("请换一张图片");
  return jpeg.slice(jpeg.indexOf(",")+1);
}

export async function readReference(file:File) {
  if (!photoAccept.split(",").includes(file.type) || file.size > 20*1024*1024)
    throw Error("请选择不超过 20 MB 的 JPG、PNG 或 WebP 照片");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src=url;
    await image.decode();
    return extractPhoto(image);
  } finally { URL.revokeObjectURL(url); }
}
