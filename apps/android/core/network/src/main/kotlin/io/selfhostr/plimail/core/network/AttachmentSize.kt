package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.models.AttachmentInfo

/**
 * The size of the file, about: the server gives the one in the mail, and base64, which files travel in, is a third larger.
 * To show and to add up, never to announce how many bytes will come.
 */
val AttachmentInfo.fileSize: Long
    get() = propertySize.toLong().coerceAtLeast(0).let { if (encoding.equals("base64", ignoreCase = true)) it / 4 * 3 else it }
