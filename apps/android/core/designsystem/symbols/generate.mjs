#!/usr/bin/env node
// Writes MaterialSymbols.kt from Material Symbols Rounded, weight 500 (Apache License 2.0), the closest open match
// to the SF Symbols of the iOS app at their regular weight: same rounded stroke ends, similar thickness.
// SF Symbols themselves may not be redistributed: never copy them here.
//
// Usage, from apps/android:
//   npm pack @material-symbols/svg-500@0.51.0 && tar xzf material-symbols-svg-500-0.51.0.tgz
//   node core/designsystem/symbols/generate.mjs package
// To add a symbol: add a row below (Kotlin name, Material Symbols name, SF Symbol of the iOS app or "-"), run it.
// A Material name ending in `-fill` takes the filled variant.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const VERSION = '0.51.0'
const STYLE = 'rounded'

/** [Kotlin name, Material Symbols name, iOS SF Symbol] */
const SYMBOLS = [
  ['QrCodeScanner', 'qr_code_scanner', 'qrcode.viewfinder'],
  ['Close', 'close', 'xmark'],
  ['ArrowBack', 'arrow_back', 'arrow.left'],
  ['Check', 'check', 'checkmark'],
  ['Menu', 'menu', 'line.3.horizontal'],
  ['Sync', 'sync', 'arrow.triangle.2.circlepath'],
  ['Search', 'search', 'magnifyingglass'],
  ['EditSquare', 'edit_square', 'square.and.pencil'],
  ['Inbox', 'inbox', 'tray'],
  ['Star', 'star', 'star'],
  ['AttachFile', 'attach_file', 'paperclip'],
  ['Archive', 'inventory_2', 'archivebox'],
  ['Delete', 'delete', 'trash'],
  ['Drafts', 'drafts', 'envelope.open'],
  ['Mail', 'mail', 'envelope'],
  ['MailFilled', 'mail-fill', 'envelope.fill'],
  ['CalendarMonth', 'calendar_month', 'calendar'],
  ['CalendarMonthFilled', 'calendar_month-fill', 'calendar'],
  ['Person', 'person', 'person'],
  ['PersonFilled', 'person-fill', 'person.fill'],
  ['Settings', 'settings', 'gearshape'],
  ['SettingsFilled', 'settings-fill', 'gearshape.fill'],
  ['Add', 'add', 'plus'],
  ['Layers', 'layers', '-'],
  ['ChevronLeft', 'chevron_left', 'chevron.left'],
  ['ChevronRight', 'chevron_right', 'chevron.right'],
  ['ExpandMore', 'keyboard_arrow_down', 'chevron.down'],
  ['ExpandLess', 'keyboard_arrow_up', 'chevron.up'],
  ['Edit', 'edit', 'pencil'],
  ['Schedule', 'schedule', 'clock'],
  ['LocationOn', 'location_on', 'mappin.and.ellipse'],
  ['Group', 'group', 'person.2'],
  ['Notifications', 'notifications', 'bell'],
  ['Repeat', 'repeat', 'repeat'],
  ['Notes', 'notes', 'text.alignleft'],
  ['Send', 'send', 'paperplane'],
  ['TextFormat', 'text_format', 'textformat'],
  ['FormatItalic', 'format_italic', 'italic'],
  ['FormatListBulleted', 'format_list_bulleted', 'list.bullet'],
  ['Mood', 'mood', 'face.smiling'],
  ['MoreHoriz', 'more_horiz', 'ellipsis'],
  ['Assistant', 'wand_stars', 'sparkles (drawn: PlimailIcons.Sparkles)'],
  ['Draft', 'draft', 'doc'],
  ['PhotoCamera', 'photo_camera', 'camera'],
  ['Image', 'image', 'photo'],
  ['PersonAdd', 'person_add', 'person.badge.plus'],
  ['Call', 'call', 'phone'],
  ['Backspace', 'backspace', 'delete.left'],
  ['Fingerprint', 'fingerprint', 'touchid'],
  ['DriveFileMove', 'drive_file_move', 'folder'],
  ['Reply', 'reply', 'arrowshape.turn.up.left'],
  ['ReplyAll', 'reply_all', 'arrowshape.turn.up.left.2'],
  ['Forward', 'forward', 'arrowshape.turn.up.right'],
  ['Flag', 'flag', 'flag'],
  ['MarkEmailUnread', 'mark_email_unread', 'envelope.badge'],
  ['Download', 'download', 'arrow.down.circle'],
  ['Folder', 'folder', 'folder'],
  ['AlternateEmail', 'alternate_email', 'at'],
  ['Signature', 'signature', 'signature'],
  ['DarkMode', 'dark_mode', 'moon'],
  ['Lock', 'lock', 'lock'],
  ['Devices', 'devices', 'laptopcomputer.and.iphone'],
  ['Info', 'info', 'info.circle'],
  ['Key', 'key', 'key'],
  ['Warning', 'warning', 'exclamationmark.triangle'],
  ['Smartphone', 'mobile', 'iphone'],
  ['Computer', 'computer', 'laptopcomputer'],
  ['FlashlightOn', 'flashlight_on', 'flashlight.on.fill'],
  ['CalendarToday', 'calendar_today', 'calendar'],
  ['ArrowUpward', 'arrow_upward', 'arrow.up'],
  ['ContentCopy', 'content_copy', 'doc.on.doc'],
  ['SelectAll', 'select_all', '-'],
  ['DoneAll', 'done_all', '-'],
  ['Refresh', 'refresh', 'arrow.clockwise'],
  ['OpenInNew', 'open_in_new', 'arrow.up.forward.app'],
  ['Spellcheck', 'spellcheck', 'textformat.abc'],
  ['ShortText', 'short_text', '-'],
  ['EditNote', 'edit_note', '-'],
  ['MoreVert', 'more_vert', '-'],
  ['CheckCircle', 'check_circle', 'checkmark.circle'],
  ['RadioButtonUnchecked', 'radio_button_unchecked', 'circle'],
  ['Sell', 'sell', 'tag'],
  ['CheckCircleFilled', 'check_circle-fill', 'checkmark.circle.fill'],
  ['StarFilled', 'star-fill', 'star.fill'],
  ['MoveToInbox', 'move_to_inbox', 'tray.and.arrow.down'],
  ['Report', 'report', 'xmark.bin'],
  ['FilterList', 'filter_list', 'line.3.horizontal.decrease'],
  ['Bedtime', 'bedtime', 'moon.zzz'],
  ['IosShare', 'ios_share', 'square.and.arrow.up'],
  ['ArrowBackIosNew', 'arrow_back_ios_new', 'chevron.left'],
  ['CloseFullscreen', 'close_fullscreen', 'arrow.down.right.and.arrow.up.left'],
  ['FormatAlignLeft', 'format_align_left', 'text.alignleft'],
  ['Translate', 'translate', 'character.bubble'],
  ['Checklist', 'checklist', 'checklist'],
  ['CalendarAddOn', 'calendar_add_on', 'calendar.badge.plus'],
  ['Undo', 'undo', 'arrow.uturn.backward'],
  ['Unsubscribe', 'unsubscribe', 'envelope.badge.shield.half.filled'],
]

const pkg = process.argv[2]
if (!pkg) {
  console.error('usage: node generate.mjs <path to the unpacked @material-symbols/svg-500 package>')
  process.exit(1)
}

const body = SYMBOLS.map(([kotlin, material, ios]) => {
  const svg = readFileSync(join(pkg, STYLE, `${material}.svg`), 'utf8')
  if (!svg.includes('viewBox="0 -960 960 960"')) throw new Error(`${material}: unexpected viewBox`)
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1])
  if (paths.length !== 1) throw new Error(`${material}: ${paths.length} paths`)
  const sf = ios === '-' ? 'no iOS counterpart' : `iOS \`${ios}\``
  return `    /** \`${material}\`, ${sf} */\n    val ${kotlin}: ImageVector by lazy { symbol("${kotlin}", "${paths[0]}") }\n`
}).join('\n')

const kt = `package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/**
 * The icon set of the whole app: Material Symbols Rounded, weight 500, Apache License 2.0, from
 * \`@material-symbols/svg-500\` ${VERSION}. The closest open match to the SF Symbols of the iOS app (regular weight):
 * each entry names the SF Symbol it stands for. Generated by \`core/designsystem/symbols/generate.mjs\`: add a symbol
 * there, do not edit the paths by hand. Filled variants end in \`Filled\` (the current tab of the bottom bar).
 */
object Symbols {
${body}
    // The SVGs use a 960 viewport whose y runs from -960 to 0: moved down by 960.
    private fun symbol(name: String, d: String): ImageVector =
        ImageVector.Builder(name, 24.dp, 24.dp, 960f, 960f).apply {
            addGroup(translationY = 960f)
            addPath(PathParser().parsePathString(d).toNodes(), fill = SolidColor(Color.Black))
            clearGroup()
        }.build()
}
`

const out = join(dirname(fileURLToPath(import.meta.url)), '../src/main/kotlin/io/selfhostr/plimail/core/designsystem/MaterialSymbols.kt')
writeFileSync(out, kt)
console.log(`${SYMBOLS.length} symbols written to ${out}`)
