export async function api<T>(path: string, data?: object): Promise<T> {
  const response = await fetch(`/api/${path}`, data === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ottonews': '1' }, body: JSON.stringify(data),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload === null) throw new Error(payload?.error || 'Ottonews ist gerade nicht erreichbar.')
  return payload as T
}
