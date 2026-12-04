export interface OrderReference {
  orderId: string
  accountId?: string
}

export const accountIdPattern = /^[a-z0-9_-]{1,100}$/
export const orderIdPattern = /^[a-z0-9_-]{1,40}$/i

export function orderKey({ orderId, accountId }: OrderReference): string {
  return `${accountId ?? ''}/${orderId}`
}

// Keep existing uppercase/numeric paths and disambiguate lowercase IDs on a case-insensitive NAS.
export function orderDirectoryName(orderId: string): string {
  return /[a-z]/.test(orderId) ? encodedOrderDirectoryName(orderId) : orderId
}

export function encodedOrderDirectoryName(orderId: string): string {
  return '~' + Buffer.from(orderId).toString('hex')
}

export function orderIdFromDirectory(directory: string): string | undefined {
  if (orderIdPattern.test(directory)) return directory
  if (!/^~(?:[a-f0-9]{2}){1,40}$/.test(directory)) return
  const orderId = Buffer.from(directory.slice(1), 'hex').toString()
  return orderIdPattern.test(orderId) && encodedOrderDirectoryName(orderId) === directory ? orderId : undefined
}
