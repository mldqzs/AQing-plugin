// 短视频分享页常把同一段文案同时放在标题和简介里。
export function videoText(title, description) {
  const heading = typeof title === 'string' ? title.trim() : ''
  const body = typeof description === 'string' ? description.trim() : ''
  const same = heading.replace(/\s+/g, ' ') === body.replace(/\s+/g, ' ')
  return { title: heading, description: same ? '' : body }
}
