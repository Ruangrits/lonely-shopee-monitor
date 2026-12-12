export function isShopeePackingPhoto(url: string) {
  return /^https:\/\/cf\.shopee\.co\.th\/file\/[\w-][\w.-]*$/.test(url)
}
