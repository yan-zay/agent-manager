/**
 * 格式化工具函数
 *
 * 提供统一的格式化逻辑，避免重复代码
 */

/**
 * 格式化时间为本地化字符串
 *
 * @param timestamp - Date 对象或 ISO 字符串
 * @param format - 格式类型：'datetime' | 'date' | 'time' | 'relative'
 * @returns 格式化后的时间字符串
 */
export function formatTime(
  timestamp: Date | string | null | undefined,
  format: 'datetime' | 'date' | 'time' | 'relative' = 'datetime'
): string {
  if (!timestamp) return ''

  const date = timestamp instanceof Date ? timestamp : new Date(timestamp)

  if (isNaN(date.getTime())) return ''

  switch (format) {
    case 'datetime':
      return date.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })

    case 'date':
      return date.toLocaleDateString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })

    case 'time':
      return date.toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })

    case 'relative':
      return formatRelativeTime(date)

    default:
      return date.toISOString()
  }
}

/**
 * 格式化相对时间（如"3分钟前"、"2小时前"）
 */
function formatRelativeTime(date: Date): string {
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffSeconds = Math.floor(diffMs / 1000)
  const diffMinutes = Math.floor(diffSeconds / 60)
  const diffHours = Math.floor(diffMinutes / 60)
  const diffDays = Math.floor(diffHours / 24)

  if (diffSeconds < 0) {
    return '刚刚'
  } else if (diffSeconds < 60) {
    return `${diffSeconds}秒前`
  } else if (diffMinutes < 60) {
    return `${diffMinutes}分钟前`
  } else if (diffHours < 24) {
    return `${diffHours}小时前`
  } else if (diffDays < 30) {
    return `${diffDays}天前`
  } else {
    return formatTime(date, 'date')
  }
}

/**
 * 格式化数字（添加千位分隔符）
 */
export function formatNumber(num: number | null | undefined): string {
  if (num == null) return '0'
  return num.toLocaleString('zh-CN')
}
