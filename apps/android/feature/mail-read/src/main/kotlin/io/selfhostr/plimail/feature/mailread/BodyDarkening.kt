package io.selfhostr.plimail.feature.mailread

/**
 * The dark theme for an HTML email, the iOS app's `BodyDarkening` (itself the web's `darkRecolor.js` and
 * `darkImages.js`), run in the page once it is laid out.
 *
 * The email is first laid out as sent (light, hidden by `pl-hide`). The script then reads every element's final
 * colours and moves them in OKLCH, keeping the hue: light backgrounds become the theme's dark, dark ones stay, text is
 * lightened until it reads (at least the contrast it had as sent, 4.5:1 at least, 15:1 at most), light borders darken.
 * Text drawn over a background image or gradient is left as sent, and so is the background it sits on. Images are
 * never recoloured: the placeholder of a blocked image is inverted, and a see-through image drawn dark (a black logo)
 * gets a light backing. A sender's own dark design (`darkCss`) is used as it is and not recoloured.
 *
 * The page's own scripts stay off: the Content-Security-Policy of [BodyDocument] allows no script at all, and the
 * server strips them; only the app's [script], evaluated by the WebView itself, runs.
 */
object BodyDarkening {
    /**
     * Whether this body is recoloured by the script: HTML, in a dark theme, without a dark design of its own to use
     * (or one that asked to stay light: the web darkens those too).
     */
    fun applies(body: ReaderBody, dark: Boolean): Boolean {
        if (!dark || body.html == null) return false
        return body.lightOnly || usableDarkCss(body) == null
    }

    /** The sender's dark CSS, unless it is empty or tries to close its `<style>`. */
    fun usableDarkCss(body: ReaderBody): String? =
        body.darkCss?.takeIf { it.isNotEmpty() && !it.contains("</style", ignoreCase = true) }

    /** The styles the page carries: the dark ones wait (`media="not all"`) until the script has recoloured the email. */
    fun styles(palette: BodyPalette): String =
        "<style id=\"pl-hide\">html{visibility:hidden}</style>" +
            "<style id=\"pl-dark\" media=\"not all\">html{color-scheme:dark}body{color:${palette.text}}" +
            "a{color:${palette.link}}blockquote{border-left-color:${palette.quote}}" +
            "*,*::before,*::after{transition:none!important}</style>"

    /** Shows the page again as it is: used when the script could not run. */
    const val REVEAL = "var h=document.getElementById('pl-hide');if(h)h.remove();"

    fun script(palette: BodyPalette): String = SOURCE.replace("__BG__", palette.background).replace("__FG__", palette.text)

    private val SOURCE = """
        (function () {
          var doc = document, win = window, root = doc.documentElement;
          var PIVOT = 0.5, MIN_TEXT = 4.5, MAX_TEXT = 15, NEUTRAL = 0.02, HIDDEN = 1.5;
          var WHITE = { r: 255, g: 255, b: 255, a: 1 };
          function reveal() { var h = doc.getElementById('pl-hide'); if (h) h.remove(); }

          function parse(v) {
            if (typeof v !== 'string') return null;
            v = v.trim().toLowerCase();
            if (v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
            var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,\/]\s*([\d.]+%?))?\s*\)$/.exec(v);
            if (!m) return null;
            var a = m[4] === undefined ? 1 : parseFloat(m[4]);
            if (m[4] && m[4].slice(-1) === '%') a /= 100;
            return { r: +m[1], g: +m[2], b: +m[3], a: Math.max(0, Math.min(1, a)) };
          }
          function hex(v) {
            var m = /^#([0-9a-f]{6})$/i.exec(v), n = parseInt(m[1], 16);
            return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
          }
          function composite(t, b) {
            var a = t.a;
            return { r: t.r * a + b.r * (1 - a), g: t.g * a + b.g * (1 - a), b: t.b * a + b.b * (1 - a), a: 1 };
          }
          function lin(c) { var s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }
          function lum(c) { return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b); }
          function contrast(a, b) {
            var la = lum(a), lb = lum(b);
            return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
          }
          function fromLin(c) { var s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; return s * 255; }
          function toLab(c) {
            var r = lin(c.r), g = lin(c.g), b = lin(c.b);
            var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
            var m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
            var s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
            return { L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
                     a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
                     b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s };
          }
          function labToLin(o) {
            var l = Math.pow(o.L + 0.3963377774 * o.a + 0.2158037573 * o.b, 3);
            var m = Math.pow(o.L - 0.1055613458 * o.a - 0.0638541728 * o.b, 3);
            var s = Math.pow(o.L - 0.0894841775 * o.a - 1.2914855480 * o.b, 3);
            return { r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                     g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                     b: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s };
          }
          function toLch(c) {
            var o = toLab(c), C = Math.hypot(o.a, o.b), h = Math.atan2(o.b, o.a) * 180 / Math.PI;
            if (h < 0) h += 360;
            return { L: o.L, C: C, h: h };
          }
          function inGamut(l) { return [l.r, l.g, l.b].every(function (c) { return c >= -1e-4 && c <= 1 + 1e-4; }); }
          function labOf(L, C, h) { return { L: L, a: C * Math.cos(h * Math.PI / 180), b: C * Math.sin(h * Math.PI / 180) }; }
          function fromLch(o) {
            var L = Math.max(0, Math.min(1, o.L)), C = Math.max(0, o.C), l = labToLin(labOf(L, C, o.h));
            if (!inGamut(l)) {
              var lo = 0, hi = C;
              for (var i = 0; i < 24; i++) {
                var mid = (lo + hi) / 2;
                if (inGamut(labToLin(labOf(L, mid, o.h)))) lo = mid; else hi = mid;
              }
              C = lo; l = labToLin(labOf(L, C, o.h));
            }
            function ch(c) { return Math.round(Math.max(0, Math.min(255, fromLin(Math.max(0, Math.min(1, c)))))); }
            return { r: ch(l.r), g: ch(l.g), b: ch(l.b), a: 1 };
          }
          function fmt(c) { return 'rgb(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ')'; }
          function same(a, b) { return Math.round(a.r) === Math.round(b.r) && Math.round(a.g) === Math.round(b.g) && Math.round(a.b) === Math.round(b.b); }
          function paintsImage(bi) {
            if (!bi || bi === 'none') return false;
            return bi.replace(/url\(\s*["']?data:,["']?\s*\)/gi, '').replace(/[\s,]/g, '').replace(/none/gi, '') !== '';
          }

          var bgRgb = hex('__BG__'), fgRgb = hex('__FG__');
          var bgLch = toLch(bgRgb);
          var A = { background: bgRgb, bgL: Math.min(bgLch.L, PIVOT - 0.05), bgTint: { C: bgLch.C, h: bgLch.h },
                    textTint: (function (t) { return { C: t.C, h: t.h }; })(toLch(fgRgb)) };

          function darkBackground(rgb) {
            var o = toLch(rgb);
            if (o.L <= PIVOT) return rgb;
            var mapped = PIVOT - ((o.L - PIVOT) * (PIVOT - A.bgL)) / (1 - PIVOT);
            return o.C < NEUTRAL ? fromLch({ L: mapped, C: A.bgTint.C, h: A.bgTint.h }) : fromLch({ L: mapped, C: o.C * 0.9, h: o.h });
          }
          function lightenTo(rgb, bg, target) {
            var lch = toLch(rgb), t = lch.C < NEUTRAL ? A.textTint : lch;
            function at(L) { return fromLch({ L: L, C: t.C, h: t.h }); }
            if (contrast(at(1), bg) < target) return contrast(WHITE, bg) > contrast(at(1), bg) ? WHITE : at(1);
            var lo = Math.max(0, toLch(bg).L), hi = 1;
            for (var i = 0; i < 20; i++) {
              var mid = (lo + hi) / 2;
              if (contrast(at(mid), bg) >= target) hi = mid; else lo = mid;
            }
            return at(hi);
          }
          function darkText(fg, lightBg, newBg) {
            var sent = contrast(fg, lightBg);
            if (sent < HIDDEN) return newBg;
            var target = Math.min(Math.max(sent, MIN_TEXT), MAX_TEXT);
            if (contrast(fg, newBg) >= target) return fg;
            return lightenTo(fg, newBg, target);
          }
          function darkBorder(color, lightBg, newBg) {
            if (toLch(color).L > PIVOT) return darkBackground(color);
            var target = Math.min(contrast(color, lightBg), 3);
            if (contrast(color, newBg) >= target) return color;
            return lightenTo(color, newBg, target);
          }

          var SKIP = { HEAD: 1, STYLE: 1, SCRIPT: 1, TITLE: 1, META: 1, LINK: 1, BASE: 1, TEMPLATE: 1, IMG: 1, PICTURE: 1, VIDEO: 1, SVG: 1 };
          var SIDES = ['top', 'right', 'bottom', 'left'];
          function hasOwnText(el) {
            for (var n = el.firstChild; n; n = n.nextSibling) {
              if (n.nodeType === 3 && n.nodeValue.trim()) return true;
            }
            return false;
          }

          function plan() {
            var out = [], state = new Map();
            var rootState = { lightBg: WHITE, newBg: A.background, island: false };
            var all = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
            all.forEach(function (el) {
              if (SKIP[el.tagName.toUpperCase()] || (el !== root && el.closest('head, svg'))) return;
              var parent = state.get(el.parentElement) || rootState;
              var s = win.getComputedStyle(el);
              var lightBg = parent.lightBg, newBg = parent.newBg, island = parent.island;
              var own = parse(s.backgroundColor), image = paintsImage(s.backgroundImage);
              if (island || image || own === null) {
                if (own && own.a > 0) lightBg = composite(own, lightBg);
                if (!island && own && own.a < 1 && !same(parent.newBg, parent.lightBg)) {
                  out.push([el, 'background-color', fmt(lightBg)]);
                }
                island = true;
                newBg = lightBg;
              } else if (own.a > 0) {
                lightBg = composite(own, lightBg);
                newBg = darkBackground(lightBg);
                out.push([el, 'background-color', fmt(newBg)]);
              }
              state.set(el, { lightBg: lightBg, newBg: newBg, island: island });
              if (island) return;
              if (hasOwnText(el) || s.display === 'list-item') {
                var color = parse(s.color), fill = parse(s.webkitTextFillColor);
                if (color && color.a > 0) out.push([el, 'color', fmt(darkText(composite(color, lightBg), lightBg, newBg))]);
                if (fill && color && fill.a === color.a && same(fill, color)) {
                  out.push([el, '-webkit-text-fill-color', 'currentcolor']);
                } else if (fill && fill.a > 0) {
                  out.push([el, '-webkit-text-fill-color', fmt(darkText(composite(fill, lightBg), lightBg, newBg))]);
                }
              }
              SIDES.forEach(function (side) {
                var width = parseFloat(s.getPropertyValue('border-' + side + '-width')) || 0;
                var style = s.getPropertyValue('border-' + side + '-style');
                if (width <= 0 || style === 'none' || style === 'hidden') return;
                var line = parse(s.getPropertyValue('border-' + side + '-color'));
                if (!line || line.a === 0) return;
                var shown = composite(line, lightBg), next = darkBorder(shown, lightBg, newBg);
                if (!same(next, shown) || line.a < 1) out.push([el, 'border-' + side + '-color', fmt(next)]);
              });
            });
            return out;
          }

          // Images: never recolored. A blocked image's placeholder is inverted; a see-through image drawn dark gets a backing.
          var PLACEHOLDER = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+"><rect width="100%" height="100%" fill="#e8e8e8"\/><\/svg>$/;
          function isPlaceholder(img) {
            var src = img.getAttribute('src') || '', prefix = 'data:image/svg+xml,';
            if (src.indexOf(prefix) !== 0) return false;
            try { return PLACEHOLDER.test(decodeURIComponent(src.slice(prefix.length))); } catch (e) { return false; }
          }
          function needsBacking(img) {
            var w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h || w * h > 1000000) return false;
            var scale = Math.min(1, 48 / Math.max(w, h)), cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
            var canvas = doc.createElement('canvas'); canvas.width = cw; canvas.height = ch;
            var g = canvas.getContext('2d', { willReadFrequently: true });
            if (!g) return false;
            var d;
            try { g.drawImage(img, 0, 0, cw, ch); d = g.getImageData(0, 0, cw, ch).data; } catch (e) { return false; }
            var transparent = 0, opaque = 0, dark = 0;
            for (var i = 0; i < d.length; i += 4) {
              if (d[i + 3] < 128) { transparent++; continue; }
              opaque++;
              if (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]) < 0.1) dark++;
            }
            var total = transparent + opaque;
            return transparent / total >= 0.1 && (opaque ? dark / opaque : 0) >= 0.3;
          }
          function images() {
            Array.prototype.forEach.call(doc.querySelectorAll('img'), function (img) {
              if (isPlaceholder(img)) { img.style.setProperty('filter', 'invert(1)', 'important'); return; }
              function back() {
                if (needsBacking(img)) img.style.setProperty('background-color', 'rgb(232, 232, 240)', 'important');
              }
              if (img.complete) back(); else img.addEventListener('load', back, { once: true });
            });
          }

          try {
            var changes = plan();
            changes.forEach(function (c) { c[0].style.setProperty(c[1], c[2], 'important'); });
            var light = doc.getElementById('pl-light'), dark = doc.getElementById('pl-dark');
            if (light) light.media = 'not all';
            if (dark) dark.media = 'all';
            var meta = doc.querySelector('meta[name="color-scheme"]');
            if (meta) meta.setAttribute('content', 'dark');
            images();
          } finally {
            reveal();
          }
        })();
    """.trimIndent()
}
