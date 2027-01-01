const { getApiBaseUrl } = require("./api");

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const SITE_NAMES = { nanjing: "南京", jiangyin: "江阴" };
const DEFAULT_MAJOR_CATEGORIES = [
  { key: "marineFish", label: "海水鱼", tone: "marine", unit: "条" },
  { key: "coral", label: "珊瑚", tone: "coral", unit: "件" },
  { key: "invertebrate", label: "无脊椎", tone: "invertebrate", unit: "只" },
  { key: "consumable", label: "耗材", tone: "consumable", unit: "件" }
];

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return String(value || "").trim();
}

// Older API responses also embedded the location in the display string.
function publicText(item, field) {
  const content = text(item[field]).replace(/^缸组养护\s*[:：]\s*/, "");
  if (/缸组|子缸|缸位|移缸|回缸|治疗桶|操作人|操作员|记录人/.test(content) ||
    [item.tankGroupName, item.subTankName, item.tankLocation, item.operator]
      .some((value) => text(value) && !/^\d+$/.test(text(value)) && content.includes(text(value)))) {
    return field === "notes" ? "" : "日常养护记录";
  }
  return content;
}

function number(value) {
  const next = Number(value || 0);
  return Number.isFinite(next) ? next : 0;
}

function unique(values) {
  const seen = Object.create(null);
  return values.filter((value) => {
    const key = text(value);
    if (!key || seen[key]) return false;
    seen[key] = true;
    return true;
  });
}

function absoluteUrl(src) {
  const value = text(src);
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("/assets/")) return value;
  if (value.startsWith("/")) return `${getApiBaseUrl()}${value}`;
  return value;
}

// Pair before skipping empty slots. Older records only supply originals.
function normalizePhotos(record) {
  const previews = asArray(record.photoPreviews);
  const photos = [], photoPreviews = [];
  asArray(record.photos).forEach((src, index) => {
    const original = absoluteUrl(src);
    if (!original) return;
    const preview = typeof previews[index] === "string" ? absoluteUrl(previews[index]) : "";
    photos.push(original);
    photoPreviews.push(preview || original);
  });
  return { photos, photoPreviews };
}

function firstVideoPreview(record) {
  const previews = asArray(record && record.videoPreviews).map(absoluteUrl);
  const previewIndex = previews.findIndex(Boolean);
  const posters = asArray(record && record.videoPosters).map(absoluteUrl);
  const fallbackPoster = text(record && record.videoPoster);
  return {
    poster: previewIndex >= 0
      ? posters[previewIndex] || fallbackPoster
      : posters.find(Boolean) || fallbackPoster,
    preview: previewIndex >= 0 ? previews[previewIndex] : ""
  };
}

function compareMediaRecency(left, right) {
  const maintenanceDelta = Number(Boolean(right && right.hasMaintenanceMedia))
    - Number(Boolean(left && left.hasMaintenanceMedia));
  if (maintenanceDelta) return maintenanceDelta;
  return text(right && right.mediaDate).localeCompare(text(left && left.mediaDate));
}

function representativeSpecimen(specimens) {
  return asArray(specimens)
    .filter((item) => item && item.image)
    .slice()
    .sort(compareMediaRecency)[0] || null;
}

function statusLabel(status) {
  if (status === "feeding") return "已开口";
  if (status === "sick") return "观察中";
  return "状态稳定";
}

function specimenTags(specimen) {
  const tags = [];
  if (specimen.daysInStore >= 14) tags.push({ key: "arrival", label: "到货14天+", tone: "arrival" });
  if (specimen.status === "feeding") tags.push({ key: "feeding", label: "已开口", tone: "feeding" });
  else if (specimen.status === "healthy") tags.push({ key: "healthy", label: "状态稳定", tone: "healthy" });
  else if (specimen.status === "sick") tags.push({ key: "sick", label: "观察中", tone: "sick" });
  if (specimen.isSpecialPrice) tags.push({ key: "special", label: "特价", tone: "special" });
  return tags;
}

function summarizeSpecimenTags(specimens, unit) {
  const totals = new Map();
  specimens.forEach((specimen) => specimenTags(specimen).forEach((tag) => {
    const current = totals.get(tag.key) || { ...tag, count: 0 };
    current.count += 1;
    totals.set(tag.key, current);
  }));
  return ["arrival", "feeding", "healthy", "sick", "special"].map((key) => totals.get(key)).filter(Boolean).map((tag) => ({
    ...tag,
    label: tag.count === specimens.length ? tag.label : `${tag.label} ${tag.count}${unit}`
  }));
}

function groupSpecimens(specimens) {
  const groups = new Map();
  asArray(specimens).forEach((specimen) => {
    // Old APIs without the full-history fingerprint must fail closed: do not
    // merge fish merely because the latest photo or video happens to match.
    const individuallyIdentified = Boolean(specimen.code || specimen.notes || !specimen.notesKnown);
    const key = JSON.stringify([
      (!individuallyIdentified && specimen.specimenGroupKey) || `single:${specimen.id}`,
      specimen.productId, specimen.siteId, specimen.inDate,
      specimen.status, specimen.price, specimen.defaultPrice,
      specimen.originalImage || specimen.image, specimen.previewVideo,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = { ...specimen, members: [], quantity: 0, tags: specimenTags(specimen) };
      groups.set(key, group);
    }
    group.members.push({ id: specimen.id, displayCode: specimen.displayCode, selectionCode: specimen.selectionCode,
      label: specimen.code ? `编号 ${specimen.code}` : `第 ${group.quantity + 1} ${specimen.unit || "条"}` });
    group.quantity += 1;
  });
  return [...groups.values()].map((group) => ({
    ...group,
    grouped: group.quantity > 1,
    cardTitle: group.productName,
  }));
}

function formatDate(value) {
  const raw = text(value);
  if (!raw) return "待确认";
  return raw.slice(0, 10);
}

function formatDateTime(value) {
  const raw = text(value);
  if (!raw) return "待确认";
  const normalized = raw.replace("T", " ");
  return normalized.length > 10 ? normalized.slice(0, 19) : normalized.slice(0, 10);
}

function daysSince(value) {
  const raw = text(value);
  if (!raw) return 0;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
}

function formatMoney(value) {
  const amount = number(value);
  if (!amount) return "价格待询";
  return `¥${Math.round(amount).toLocaleString("zh-CN")}`;
}

function utf8Bytes(value) {
  const encoded = encodeURIComponent(String(value || ""));
  const bytes = [];
  for (let index = 0; index < encoded.length; index += 1) {
    const char = encoded[index];
    if (char === "%") {
      bytes.push(parseInt(encoded.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(char.charCodeAt(0));
    }
  }
  return bytes;
}

function base64Url(value) {
  const bytes = utf8Bytes(value);
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    const triple = (a << 16) | ((b || 0) << 8) | (c || 0);
    output += BASE64_CHARS[(triple >> 18) & 63];
    output += BASE64_CHARS[(triple >> 12) & 63];
    output += index + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : "=";
    output += index + 2 < bytes.length ? BASE64_CHARS[triple & 63] : "=";
  }
  return output.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function buildPublicSelectionCode(stockItemId) {
  const normalized = text(stockItemId);
  return normalized ? `MFISH-${base64Url(normalized)}` : "";
}

function normalizeCatalog(value) {
  const catalog = value || {};
  const categoryMajorMap = catalog.speciesCategoryMajorMap && typeof catalog.speciesCategoryMajorMap === "object"
    ? catalog.speciesCategoryMajorMap
    : {};
  return {
    majorCategories: asArray(catalog.majorCategories).map((item) => ({
      key: text(item && item.key),
      label: text(item && item.label)
    })).filter((item) => item.key),
    speciesCategories: asArray(catalog.speciesCategories).map(text).filter(Boolean),
    speciesCategoryMajorMap: Object.keys(categoryMajorMap).reduce((result, key) => {
      const category = text(key);
      const majorKey = text(categoryMajorMap[key]);
      if (category && majorKey) result[category] = majorKey;
      return result;
    }, {}),
    species: asArray(catalog.species).map((item) => ({
      id: text(item.id),
      name: text(item.name),
      scientificName: text(item.scientificName),
      category: text(item.category),
      commonNames: asArray(item.commonNames).map(text).filter(Boolean),
      description: text(item.description),
      imageUrl: absoluteUrl(item.imageUrl)
    })).filter((item) => item.id),
    products: asArray(catalog.products).map((item) => ({
      id: text(item.id),
      speciesId: text(item.speciesId),
      name: text(item.name),
      size: text(item.size),
      origin: text(item.origin),
      imageUrl: absoluteUrl(item.imageUrl),
      defaultPrice: number(item.defaultPrice)
    })).filter((item) => item.id && item.speciesId),
    stock: asArray(catalog.stock).map((item) => ({
      id: text(item.id),
      productId: text(item.productId),
      siteId: text(item.siteId),
      siteName: SITE_NAMES[text(item.siteId)] || text(item.siteName) || "所在地待确认",
      code: text(item.code),
      notes: publicText(item, "notes"),
      // Site filters can rebuild the view from the normalized public cache.
      notesKnown: item.notesKnown !== false && typeof item.notes === "string",
      specimenGroupKey: text(item.specimenGroupKey),
      status: text(item.status),
      inDate: text(item.inDate),
      basePrice: number(item.basePrice)
    })).filter((item) => item.id && item.productId),
    bioRecords: asArray(catalog.bioRecords).map((item, index) => {
      const { photos, photoPreviews } = normalizePhotos(item);
      const videos = asArray(item.videos).map(absoluteUrl).filter(Boolean);
      const videoPosters = asArray(item.videoPosters).map(absoluteUrl);
      const videoPreviews = asArray(item.videoPreviews).map(absoluteUrl);
      const legacyPoster = absoluteUrl(item.posterUrl || item.poster || item.videoPoster);
      const legacyPreview = absoluteUrl(item.previewVideoUrl || item.previewVideo || item.previewUrl);
      return {
        id: text(item.id) || `fallback-${text(item.stockItemId)}-${index}`,
        stockItemId: text(item.stockItemId),
        date: text(item.date),
        text: publicText(item, "text"),
        sourceType: text(item.sourceType),
        photoCount: Math.max(number(item.photoCount), photos.length),
        videoCount: Math.max(number(item.videoCount), videos.length),
        photos,
        photoPreviews,
        videos,
        videoPosters: videoPosters.length ? videoPosters : legacyPoster ? [legacyPoster] : [],
        videoPreviews: videoPreviews.length ? videoPreviews : legacyPreview ? [legacyPreview] : [],
        videoPoster: legacyPoster
      };
    }).filter((item) => item.stockItemId)
  };
}

function priceRange(values) {
  const prices = values.map(number).filter((value) => value > 0).sort((a, b) => a - b);
  if (!prices.length) return "价格待询";
  const min = prices[0];
  const max = prices[prices.length - 1];
  return min === max ? formatMoney(min) : `${formatMoney(min)}-${formatMoney(max)}`;
}

function inferMajorKey(category, categoryMajorMap) {
  const normalized = text(category);
  const mapped = text(categoryMajorMap && categoryMajorMap[normalized]);
  if (mapped && DEFAULT_MAJOR_CATEGORIES.some((item) => item.key === mapped)) return mapped;
  if (/珊瑚/.test(normalized)) return "coral";
  if (/耗材/.test(normalized)) return "consumable";
  if (/虾|蟹|贝|螺|海星|无脊椎/.test(normalized)) return "invertebrate";
  return "marineFish";
}

function buildMajorDefinitions(normalized) {
  const providedByKey = Object.create(null);
  normalized.majorCategories.forEach((item) => {
    providedByKey[item.key] = item;
  });
  return DEFAULT_MAJOR_CATEGORIES.map((item) => ({
    ...item,
    label: providedByKey[item.key] && providedByKey[item.key].label || item.label
  }));
}

function groupByField(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    const key = row[field];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function buildViewModel(catalog, siteId = "all") {
  const normalized = normalizeCatalog(catalog);
  if (siteId && siteId !== "all") {
    normalized.stock = normalized.stock.filter((item) => item.siteId === siteId);
  }
  const majorDefinitions = buildMajorDefinitions(normalized);
  const majorByKey = Object.create(null);
  const speciesById = Object.create(null);
  const productsBySpecies = Object.create(null);
  const stockByProduct = Object.create(null);
  const latestBioByStock = Object.create(null);
  const bioByStock = Object.create(null);

  majorDefinitions.forEach((item) => {
    majorByKey[item.key] = item;
  });
  normalized.species.forEach((item) => {
    speciesById[item.id] = item;
  });
  normalized.products.forEach((item) => {
    if (!productsBySpecies[item.speciesId]) productsBySpecies[item.speciesId] = [];
    productsBySpecies[item.speciesId].push(item);
  });
  normalized.stock.forEach((item) => {
    if (!stockByProduct[item.productId]) stockByProduct[item.productId] = [];
    stockByProduct[item.productId].push(item);
  });
  normalized.bioRecords.forEach((record) => {
    if (!bioByStock[record.stockItemId]) bioByStock[record.stockItemId] = [];
    bioByStock[record.stockItemId].push(record);
    const current = latestBioByStock[record.stockItemId];
    if (!current || record.date > current.date) latestBioByStock[record.stockItemId] = record;
  });

  Object.keys(bioByStock).forEach((stockItemId) => {
    bioByStock[stockItemId].sort((left, right) => right.date.localeCompare(left.date));
  });

  const specimens = [];
  normalized.products.forEach((product) => {
    const species = speciesById[product.speciesId] || {};
    asArray(stockByProduct[product.id]).forEach((stock) => {
      const latestBio = latestBioByStock[stock.id];
      const records = asArray(bioByStock[stock.id]);
      const previewMedia = firstVideoPreview(latestBio);
      const latestPhotoRecord = records.find((record) => record.photos.length);
      // Prefer a real maintenance photo for the idle card. Generated video
      // posters are only needed when the fish has never had a photo, which
      // avoids a cold-start transcode stampede on long lists.
      const maintenanceImage = latestPhotoRecord?.photoPreviews[0] || previewMedia.poster;
      const defaultImage = product.imageUrl || species.imageUrl || "";
      const image = maintenanceImage || product.imageUrl || species.imageUrl || "";
      const mediaDate = previewMedia.poster || previewMedia.preview
        ? text(latestBio && latestBio.date)
        : text(latestPhotoRecord && latestPhotoRecord.date);
      const stockPrice = number(stock.basePrice);
      const defaultPrice = number(product.defaultPrice);
      const price = stockPrice || defaultPrice || 0;
      const isSpecialPrice = stockPrice > 0 && defaultPrice > 0 && stockPrice < defaultPrice;
      specimens.push({
        id: stock.id,
        specimenGroupKey: stock.specimenGroupKey,
        displayCode: stock.code || stock.id,
        code: stock.code || "",
        notes: stock.notes,
        notesKnown: stock.notesKnown,
        selectionCode: buildPublicSelectionCode(stock.id),
        productId: product.id,
        siteId: stock.siteId,
        siteName: stock.siteName,
        speciesId: product.speciesId,
        speciesName: species.name || "未命名品种",
        scientificName: species.scientificName || "",
        subtitle: species.scientificName || product.origin || "来源待确认",
        category: species.category || "其他",
        unit: DEFAULT_MAJOR_CATEGORIES.find((item) => item.key === inferMajorKey(species.category || "其他", normalized.speciesCategoryMajorMap)).unit,
        productName: product.name || species.name || "未命名个体",
        size: product.size || "待确认",
        origin: product.origin || "来源待确认",
        image,
        originalImage: latestPhotoRecord?.photos[0] || image,
        fallbackImage: maintenanceImage && defaultImage !== image ? defaultImage : "",
        previewVideo: previewMedia.preview,
        hasVideoPreview: Boolean(previewMedia.preview),
        hasMaintenanceMedia: Boolean(maintenanceImage || previewMedia.preview),
        mediaDate,
        price,
        priceText: formatMoney(price),
        defaultPrice,
        defaultPriceText: formatMoney(defaultPrice),
        isSpecialPrice,
        status: stock.status || "healthy",
        statusText: statusLabel(stock.status),
        statusClass: stock.status === "feeding" ? "feeding" : stock.status === "sick" ? "sick" : "healthy",
        inDate: stock.inDate,
        arrivalDate: formatDate(stock.inDate),
        daysInStore: daysSince(stock.inDate),
        latestBioText: latestBio ? latestBio.text || "查看照片与视频记录" : "查看维护档案",
        latestBioDate: latestBio ? formatDate(latestBio.date) : "",
        hasPhoto: Boolean(image)
      });
    });
  });

  specimens.forEach((specimen) => { specimen.tags = specimenTags(specimen); });

  const byProduct = groupByField(specimens, "productId");
  const bySpecies = groupByField(specimens, "speciesId");
  const byCategory = groupByField(specimens, "category");
  const productCards = normalized.products.map((product) => {
    const species = speciesById[product.speciesId] || {};
    const productSpecimens = byProduct.get(product.id) || [];
    // Cards can combine specimens at both stores. Only name a store when
    // every visible specimen belongs to that same known location.
    const site = productSpecimens[0]?.siteId;
    const siteLabel = Object.prototype.hasOwnProperty.call(SITE_NAMES, site)
      && productSpecimens.every((item) => item.siteId === site) ? SITE_NAMES[site] : "";
    const prices = productSpecimens.map((item) => item.price).filter((value) => value > 0);
    const minPrice = prices.length ? Math.min(...prices) : product.defaultPrice;
    const category = species.category || "其他";
    const majorKey = inferMajorKey(category, normalized.speciesCategoryMajorMap);
    return {
      id: product.id,
      speciesId: product.speciesId,
      name: product.name || species.name || "未命名商品",
      speciesName: species.name || "未命名品种",
      scientificName: species.scientificName || "",
      category,
      majorKey,
      size: product.size || "待确认",
      origin: product.origin || "来源待确认",
      image: product.imageUrl || species.imageUrl || "",
      fallbackImage: product.imageUrl && product.imageUrl !== species.imageUrl ? species.imageUrl || "" : "",
      previewVideo: "",
      hasVideoPreview: false,
      tags: summarizeSpecimenTags(productSpecimens, DEFAULT_MAJOR_CATEGORIES.find((item) => item.key === majorKey).unit),
      siteLabel,
      specimenCount: productSpecimens.length,
      price: minPrice,
      priceText: formatMoney(minPrice),
      priceNote: minPrice > 0 ? "起" : "",
      keywords: [
        product.name,
        product.size,
        product.origin,
        species.name,
        species.scientificName,
        species.category,
        ...asArray(species.commonNames)
      ].join(" ").toLowerCase()
    };
  }).filter((item) => item.specimenCount > 0);

  const productsByCategory = groupByField(productCards, "category");
  const visibleProducts = new Set(productCards.map((item) => item.id));
  const categories = unique([
    ...normalized.speciesCategories,
    ...normalized.species.map((item) => item.category)
  ]).map((category) => {
    const categorySpecimens = byCategory.get(category) || [];
    const categoryProducts = productsByCategory.get(category) || [];
    const speciesIds = unique(categorySpecimens.map((item) => item.speciesId));
    const majorKey = inferMajorKey(category, normalized.speciesCategoryMajorMap);
    const major = majorByKey[majorKey] || DEFAULT_MAJOR_CATEGORIES[0];
    return {
      key: category,
      label: category,
      majorKey,
      tone: major.tone,
      unit: major.unit,
      speciesCount: speciesIds.length,
      productCount: categoryProducts.length,
      specimenCount: categorySpecimens.length
    };
  }).filter((item) => item.specimenCount > 0);

  const majorGroups = majorDefinitions.map((major) => {
    const minorCategories = categories.filter((item) => item.majorKey === major.key);
    const lastRowStart = Math.max(0, minorCategories.length - (minorCategories.length % 2 || 2));
    return {
      ...major,
      categories: minorCategories.map((item, index) => ({
        ...item,
        isLastRow: index >= lastRowStart
      })),
      categoryCount: minorCategories.length,
      productCount: minorCategories.reduce((total, item) => total + item.productCount, 0),
      specimenCount: minorCategories.reduce((total, item) => total + item.specimenCount, 0)
    };
  }).filter((item) => item.specimenCount > 0);

  const speciesCards = normalized.species.map((species) => {
    const speciesSpecimens = bySpecies.get(species.id) || [];
    const speciesProducts = asArray(productsBySpecies[species.id])
      .filter((product) => visibleProducts.has(product.id));
    const featuredSpecimen = representativeSpecimen(speciesSpecimens);
    const commonNamesText = species.commonNames.join(" / ");
    return {
      id: species.id,
      name: species.name || "未命名品种",
      scientificName: species.scientificName,
      category: species.category || "其他",
      commonNamesText,
      subtitle: species.scientificName || commonNamesText || "公开品种",
      description: species.description,
      image: featuredSpecimen ? featuredSpecimen.image : species.imageUrl || "",
      fallbackImage: featuredSpecimen && featuredSpecimen.fallbackImage || species.imageUrl || "",
      previewVideo: featuredSpecimen && featuredSpecimen.previewVideo || "",
      hasVideoPreview: Boolean(featuredSpecimen && featuredSpecimen.previewVideo),
      specimenCount: speciesSpecimens.length,
      productCount: speciesProducts.length,
      priceRange: priceRange(speciesSpecimens.map((item) => item.price)),
      latestArrival: formatDate(speciesSpecimens.map((item) => item.inDate).sort().reverse()[0]),
      keywords: [
        species.name,
        species.scientificName,
        species.category,
        ...species.commonNames,
        ...speciesProducts.map((item) => item.name)
      ].join(" ").toLowerCase()
    };
  }).filter((item) => item.specimenCount > 0);

  return {
    catalog: normalized,
    majorGroups,
    categories,
    productCards,
    speciesCards,
    specimens,
    totalProducts: productCards.length,
    totalSpecies: speciesCards.length,
    totalSpecimens: specimens.length
  };
}

function filterSpecies(viewModel, categoryKey, keyword) {
  const query = text(keyword).toLowerCase();
  return viewModel.speciesCards.filter((item) => {
    const categoryMatched = !categoryKey || item.category === categoryKey;
    const keywordMatched = !query || item.keywords.indexOf(query) >= 0;
    return categoryMatched && keywordMatched;
  });
}

function filterProducts(viewModel, categoryKey, keyword) {
  const query = text(keyword).toLowerCase();
  return viewModel.productCards.filter((item) => {
    const categoryMatched = !categoryKey || item.category === categoryKey;
    const keywordMatched = !query || item.keywords.indexOf(query) >= 0;
    return categoryMatched && keywordMatched;
  });
}

function filterSpecimens(viewModel, selection, filterKey) {
  const criteria = selection && typeof selection === "object"
    ? selection
    : { speciesId: selection };
  const speciesId = text(criteria.speciesId);
  const productId = text(criteria.productId);
  const siteId = text(criteria.siteId);
  return viewModel.specimens.filter((item) => {
    if (speciesId && item.speciesId !== speciesId) return false;
    if (productId && item.productId !== productId) return false;
    if (siteId && siteId !== "all" && item.siteId !== siteId) return false;
    if (filterKey === "quarantined") return item.daysInStore >= 14;
    if (filterKey === "feeding") return item.status === "feeding";
    if (filterKey === "healthy") return item.status === "healthy";
    if (filterKey === "special") return item.isSpecialPrice;
    return true;
  });
}

function findProduct(viewModel, productId) {
  return viewModel.productCards.find((item) => item.id === productId) || null;
}

function findSpecimen(viewModel, stockItemId) {
  return viewModel.specimens.find((item) => item.id === stockItemId) || null;
}

function normalizeTimeline(records, specimen) {
  const events = [];
  if (specimen && specimen.inDate) {
    events.push({
      id: `${specimen.id}-stock-in`,
      date: specimen.inDate,
      dateText: formatDate(specimen.inDate),
      title: "入库",
      text: "建立库存记录",
      photos: [],
      photoPreviews: [],
      videos: [],
      videoItems: []
    });
  }
  asArray(records).map((item, index) => {
    const recordId = text(item.id) || `fallback-${text(item.stockItemId) || text(specimen && specimen.id)}-${index}`;
    const { photos, photoPreviews } = normalizePhotos(item);
    const posters = asArray(item.videoPosters).map(absoluteUrl);
    const playbacks = asArray(item.videoPlaybacks).map(absoluteUrl);
    // Keep the original indexes until posters and videos have been paired.
    const videoItems = asArray(item.videos).map((src, videoIndex) => ({
      id: `${recordId}-video-${videoIndex}`,
      index: videoIndex,
      src: src ? playbacks[videoIndex] || absoluteUrl(src) : "",
      poster: posters[videoIndex] || photoPreviews[0] || ""
    })).filter((video) => video.src);
    const videos = videoItems.map((video) => video.src);
    const photoCount = Math.max(number(item.photoCount), photos.length);
    const videoCount = Math.max(number(item.videoCount), videos.length);
    const mediaParts = [];
    if (photoCount) mediaParts.push(`${photoCount} 张照片`);
    if (videoCount) mediaParts.push(`${videoCount} 个视频`);
    const mediaSummary = mediaParts.join(" · ");
    const isDailyCare = item.sourceType === "dailyCare" || item.sourceType === "dailyLog";
    return {
      id: recordId,
      date: text(item.date),
      dateText: formatDateTime(item.date),
      title: isDailyCare ? "日常养护" : "观察/治疗记录",
      text: publicText(item, "text") || (mediaSummary ? `本次记录包含 ${mediaSummary}` : "本次记录未填写文字内容"),
      mediaSummary,
      mediaUnavailable: photoCount > photos.length || videoCount > videos.length,
      photos,
      photoPreviews,
      videos,
      videoItems
    };
  }).sort((a, b) => a.date.localeCompare(b.date)).forEach((item) => events.push(item));
  return events;
}

module.exports = {
  buildPublicSelectionCode,
  buildViewModel,
  filterProducts,
  filterSpecies,
  filterSpecimens,
  groupSpecimens,
  findProduct,
  findSpecimen,
  formatDate,
  formatMoney,
  normalizeTimeline
};
