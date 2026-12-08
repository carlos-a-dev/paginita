/** What the error page (`error.vue`) needs from Nuxt's error. */
export interface ErrorPageInput {
  statusCode?: number | string
  message?: string
  statusMessage?: string
}

export interface ErrorPageText {
  /** HTTP status shown above the heading (500 when Nuxt gives none). */
  statusCode: number
  notFound: boolean
  /** The page's one H1. */
  heading: string
  /** The document title. */
  title: string
  /** The sentence under the heading. */
  message: string
}

const NOT_FOUND_MESSAGE = 'Oops! The page you are looking for could not be found.'
const SERVER_ERROR_MESSAGE = 'Sorry, something went wrong on our end. We are looking into it.'
const OTHER_ERROR_MESSAGE = 'An unexpected error occurred.'

/**
 * The error page's wording for a status: "Page not found" for 404, and
 * "Something went wrong" for every other error, in the heading and the title.
 */
export function errorPageText(error?: ErrorPageInput | null): ErrorPageText {
  const code = Number(error?.statusCode)
  const statusCode = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500
  const notFound = statusCode === 404
  const heading = notFound ? 'Page not found' : 'Something went wrong'
  const title = `Error ${statusCode} - ${notFound ? 'Page Not Found' : 'Something Went Wrong'}`

  // Nuxt's own 404 text ("Page not found") would only repeat the heading.
  const detail = (error?.message || error?.statusMessage || '').trim()
  let message: string
  if (notFound) message = NOT_FOUND_MESSAGE
  else if (detail && detail.toLowerCase() !== heading.toLowerCase()) message = detail
  else message = statusCode >= 500 ? SERVER_ERROR_MESSAGE : OTHER_ERROR_MESSAGE

  return { statusCode, notFound, heading, title, message }
}
