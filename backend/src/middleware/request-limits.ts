import type { ErrorRequestHandler, RequestHandler } from 'express'
import { error } from '../utils/result.js'

export function createContentLengthGate(maxBytes: number): RequestHandler {
  return (req, res, next) => {
    const rawLength = req.headers['content-length']
    if (rawLength === undefined) {
      next()
      return
    }
    if (Array.isArray(rawLength) || !/^\d+$/.test(rawLength)) {
      res.status(400).json(error('Invalid Content-Length header'))
      return
    }
    const length = Number(rawLength)
    if (!Number.isSafeInteger(length)) {
      res.status(400).json(error('Invalid Content-Length header'))
      return
    }
    if (length > maxBytes) {
      res.status(413).json(error(`Request body exceeds ${maxBytes} bytes`))
      return
    }
    next()
  }
}

export const requestSizeErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (
    err &&
    typeof err === 'object' &&
    ('type' in err ? err.type === 'entity.too.large' : false)
  ) {
    res.status(413).json(error('Request body is too large'))
    return
  }
  next(err)
}
