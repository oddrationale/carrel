/* @ds-bundle: {"format":4,"namespace":"Carrel","components":[{"name":"Icon"},{"name":"Button"},{"name":"IconButton"},{"name":"Fab"},{"name":"Badge"},{"name":"ProgressBar"},{"name":"SeekSlider"},{"name":"BookCover"},{"name":"ListRow"},{"name":"BookRow"},{"name":"Shelf"},{"name":"TopAppBar"},{"name":"NavigationBar"},{"name":"SearchField"},{"name":"Chip"},{"name":"SegmentedControl"},{"name":"Switch"},{"name":"BottomSheet"},{"name":"Snackbar"},{"name":"TonalCard"},{"name":"MiniPlayer"},{"name":"CostApproval"},{"name":"LibrarianMessage"},{"name":"Flashcard"},{"name":"Logo"}]} */
(function () {
  var React = window.React, h = React.createElement;
  function cx() { return Array.prototype.filter.call(arguments, Boolean).join(' '); }
  function omit(o, keys) { var r = {}; for (var k in o) if (keys.indexOf(k) < 0) r[k] = o[k]; return r; }

  // 24px stroke icons in the Lucide style (1.5px stroke, round caps). Strings are paths; objects carry their own fill/stroke.
  var PATHS = {
    play: ['M8 5.5v13l10.5-6.5z'],
    pause: ['M8 5v14', 'M16 5v14'],
    back30: ['M4 12a8 8 0 1 0 2.3-5.6', 'M4 4v4h4', 'M9.5 10.5h2a1 1 0 0 1 0 2h-1 1a1 1 0 0 1 0 2h-2', 'M14.5 10.5h1.5v4h-1.5z'],
    fwd30: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v4h-4', 'M8 10.5h2a1 1 0 0 1 0 2H9h1a1 1 0 0 1 0 2H8', 'M13 10.5h1.5v4H13z'],
    skipPrev: ['M18 19L8 12l10-7z', 'M6 5v14'],
    skipNext: ['M6 5l10 7-10 7z', 'M18 5v14'],
    search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
    x: ['M6 6l12 12', 'M18 6L6 18'],
    back: ['M14.5 6l-6 6 6 6'],
    chevronRight: ['M9.5 6l6 6-6 6'],
    chevronDown: ['M6 9.5l6 6 6-6'],
    plus: ['M12 5v14', 'M5 12h14'],
    check: ['M5 12.5l4.5 4.5L19 7'],
    download: ['M12 4v11', 'M7 10.5l5 5 5-5', 'M5 19.5h14'],
    downloaded: [{ d: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', fill: 'currentColor', stroke: 'none' }, { d: 'M12 7v8.5M8.5 12l3.5 3.5 3.5-3.5', stroke: 'var(--bg)' }],
    cloud: ['M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 8.5 4.5 4.5 0 0 1 17 18z'],
    headphones: ['M4 17v-4a8 8 0 0 1 16 0v4', 'M4 15h3v5H5a1 1 0 0 1-1-1z', 'M20 15h-3v5h2a1 1 0 0 0 1-1z'],
    book: ['M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z', 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z'],
    library: ['M16 6l4 14', 'M12 6v14', 'M8 8v12', 'M4 4v16'],
    study: ['M5 7h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z', 'M7 4h11a3 3 0 0 1 3 3v9'],
    settings: ['M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
    sparkle: ['M10.5 3.5l1.7 4.8 4.8 1.7-4.8 1.7-1.7 4.8-1.7-4.8L4 10l4.8-1.7z', 'M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'],
    pencil: ['M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4z'],
    newChat: ['M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6', 'M17.5 3.5a2.1 2.1 0 0 1 3 3L13 14l-4 1 1-4z'],
    history: ['M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5', 'M3.5 4v4.5H8', 'M12 8v4l3 2'],
    undo: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    file: ['M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M14 3v5h5'],
    trash: ['M5 7h14', 'M10 7V5h4v2', 'M7 7l1 13h8l1-13'],
    info: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 11v5', 'M12 8h.01'],
    wave: ['M6 18V11', 'M10 18V6', 'M14 18v-9', 'M18 18v-5'],
    more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
    alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
    quote: ['M5 18V12a5 5 0 0 1 5-5', 'M5 12h4v6H5', 'M14 18v-6a5 5 0 0 1 5-5', 'M14 12h4v6h-4']
  };
  function Icon(p) {
    var size = p.size || 20, d = PATHS[p.name] || [];
    return h('svg', { className: cx('crl-icon', p.className), width: size, height: size, viewBox: '0 0 24 24', fill: p.name === 'play' || p.name === 'skipPrev' || p.name === 'skipNext' ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: p.name === 'more' ? 2.5 : 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': p.label ? undefined : true, role: p.label ? 'img' : undefined, 'aria-label': p.label },
      d.map(function (x, i) { return typeof x === 'string' ? h('path', { key: i, d: x }) : h('path', { key: i, d: x.d, fill: x.fill, stroke: x.stroke }); }));
  }

  // Variants: primary (filled), outlined (default), tonal, text, danger (text), danger-outline.
  // Obsolete names still map: secondary -> outlined, ghost -> text.
  var BTN_ALIAS = { secondary: 'outlined', ghost: 'text' };
  function Button(p) {
    var rest = omit(p, ['variant', 'size', 'icon', 'block', 'className', 'children']);
    var v = BTN_ALIAS[p.variant] || p.variant || 'outlined';
    return h('button', Object.assign({ type: 'button' }, rest, { className: cx('crl-btn', v !== 'outlined' && 'crl-btn-' + v, p.size === 'sm' && 'crl-btn-sm', p.block && 'crl-btn-block', p.className) }),
      p.icon ? h(Icon, { name: p.icon, size: p.size === 'sm' ? 18 : 20 }) : null, p.children);
  }

  function IconButton(p) {
    var rest = omit(p, ['icon', 'label', 'variant', 'size', 'pressed', 'iconSize', 'className']);
    return h('button', Object.assign({ type: 'button', 'aria-label': p.label, title: p.label, 'aria-pressed': p.pressed == null ? undefined : !!p.pressed }, rest, { className: cx('crl-iconbtn', p.variant === 'primary' && 'crl-iconbtn-primary', p.size === 'lg' && 'crl-iconbtn-lg', p.className) }),
      h(Icon, { name: p.icon, size: p.iconSize || (p.size === 'lg' ? 36 : 24) }));
  }

  function Fab(p) {
    var rest = omit(p, ['icon', 'label', 'extended', 'className']);
    return h('button', Object.assign({ type: 'button', 'aria-label': p.label }, rest, { className: cx('crl-fab', p.extended && 'crl-fab-ext', p.className) }),
      h(Icon, { name: p.icon || 'sparkle', size: 24 }), p.extended ? h('span', { 'aria-hidden': true }, p.label) : null);
  }

  function Badge(p) {
    return h('span', { className: cx('crl-badge', p.tone && p.tone !== 'neutral' && 'crl-badge-' + p.tone) }, p.icon ? h(Icon, { name: p.icon, size: 14 }) : null, p.children);
  }

  function ProgressBar(p) {
    var v = Math.max(0, Math.min(1, p.value || 0));
    return h('span', { className: cx('crl-progress', p.className), role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(v * 100), 'aria-label': p.label || 'Progress' },
      h('span', { style: { width: (v * 100) + '%' } }));
  }

  function SeekSlider(p) {
    var max = p.max || 1, s = React.useState(p.value || 0), val = p.onChange ? (p.value || 0) : s[0];
    var pct = Math.max(0, Math.min(100, val / max * 100)) + '%';
    return h('div', { className: 'crl-seek-wrap' },
      h('input', { type: 'range', className: 'crl-seek', min: 0, max: max, step: p.step || 1, value: val, style: { '--p': pct }, 'aria-label': p.label || 'Seek', 'aria-valuetext': p.elapsed,
        onChange: function (e) { var n = Number(e.target.value); s[1](n); p.onChange && p.onChange(n); } }),
      p.elapsed || p.remaining ? h('div', { className: 'crl-seek-times' }, h('span', null, p.elapsed), h('span', null, p.remaining)) : null);
  }

  var COVER_W = { xs: 32, row: 40, sm: 64, md: 112, lg: 160, xl: 256 };
  function BookCover(p) {
    var size = p.size || 'md', fill = size === 'fill', w = fill ? undefined : COVER_W[size], small = size === 'xs' || size === 'row';
    var ph = null;
    if (!p.src && !p.audio) {
      var ini = String(p.title || '').replace(/^The /, '').charAt(0);
      ph = small ? h('span', { className: 'crl-cover-ph crl-cover-ph-initial' }, h('b', null, ini))
                 : h('span', { className: 'crl-cover-ph' }, h('b', null, p.title), p.author && size !== 'sm' ? h('i', null, p.author) : null);
    }
    return h('span', { className: cx('crl-cover', fill && 'crl-cover-fill', p.light && 'crl-cover-light', p.audio && !p.src && 'crl-cover-audio', p.className), style: w ? { width: w } : undefined },
      p.src ? h('img', { src: p.src, alt: p.title ? p.title + ' cover' : '' }) : null,
      p.audio && !p.src ? h(Icon, { name: 'headphones', size: small ? 18 : 28 }) : null,
      ph);
  }

  // Leading slot: an icon (24) or, with lead40, a 40px slot for thumbnails and folder icons.
  function ListRow(p) {
    var Tag = p.onClick || p.href ? (p.href ? 'a' : 'button') : 'div';
    var props = { className: cx('crl-listrow', p.tall && 'crl-listrow-tall', p.danger && 'crl-listrow-danger', !p.onClick && !p.href && 'crl-listrow-static', p.className), onClick: p.onClick };
    if (Tag === 'button') props.type = 'button';
    if (Tag === 'a') props.href = p.href;
    var lead = p.cover !== undefined ? h(BookCover, { src: p.cover, title: p.coverTitle || p.title, light: p.coverLight, size: 'row' }) : (typeof p.icon === 'string' ? h(Icon, { name: p.icon, size: 24 }) : p.icon);
    return h(Tag, props,
      lead ? h('span', { className: cx('crl-listrow-lead', (p.cover !== undefined || p.lead40) && 'crl-listrow-lead-40') }, lead) : null,
      h('span', { className: 'crl-listrow-main' },
        h('span', { className: cx('crl-listrow-title', p.oneLine && 'crl-listrow-one', p.strong && 'body-strong') }, p.title),
        p.supporting ? h('span', { className: cx('crl-listrow-sub', p.warning && 'crl-warn') }, p.warning ? h(Icon, { name: 'alert', size: 16 }) : null, p.supporting) : null,
        p.children || null),
      p.value != null || p.trailing || p.chevron ? h('span', { className: 'crl-listrow-trail' }, p.value != null ? p.value : null, p.trailing || null, p.chevron ? h(Icon, { name: 'chevronRight', size: 20 }) : null) : null);
  }

  function GroupLabel(p) { return h('h3', { className: 'crl-group-label' }, p.children); }

  function BookRow(p) {
    return h(ListRow, { cover: p.cover || null, coverTitle: p.title, coverLight: p.coverLight, title: p.title, supporting: p.author, tall: true, oneLine: true, onClick: p.onClick || function () {}, trailing: p.action, className: 'crl-row' },
      p.badges && p.badges.length ? h('span', { className: 'crl-row-meta' }, p.badges.map(function (b, i) { return h(Badge, Object.assign({ key: i }, typeof b === 'string' ? { children: b } : b)); })) : null,
      p.progress != null ? h(ProgressBar, { value: p.progress, label: 'Read ' + Math.round(p.progress * 100) + '%' }) : null);
  }

  function Shelf(p) {
    return h('section', { className: cx('crl-shelf', p.layout === 'scroll' && 'crl-shelf-scroll') },
      h('div', { className: 'crl-shelf-head' }, h('h3', null, p.title), p.actionLabel ? h('a', { href: p.href || '#' }, p.actionLabel, h(Icon, { name: 'chevronRight', size: 18 })) : null),
      h('div', { className: 'crl-shelf-items' }, (p.books || []).map(function (b, i) {
        var pct = b.progress != null ? Math.round(b.progress * 100) : null;
        return h('button', { key: i, type: 'button', className: 'crl-shelf-item', onClick: b.onClick },
          h(BookCover, { src: b.cover, title: b.title, author: b.author, light: b.light, size: p.layout === 'scroll' ? 'md' : 'fill' }),
          pct != null || b.downloaded ? h('span', { className: 'crl-shelf-prog' }, pct != null ? h(ProgressBar, { value: b.progress, label: pct + '% read' }) : h('span', { style: { flex: 1 } }), b.downloaded ? h(Icon, { name: 'downloaded', size: 16, label: 'On this phone' }) : null) : null,
          h('span', { className: 'crl-shelf-meta' }, h('span', { className: 'crl-shelf-title' }, b.title), b.author ? h('span', { className: 'crl-shelf-author' }, b.author) : null));
      })));
  }

  // variant: small (default) or large (a tab root: clear bar, large title tucked under it; lifted once scrolled).
  function TopAppBar(p) {
    var large = p.variant === 'large', two = !!p.subtitle;
    var nav = p.nav ? h(IconButton, { icon: p.nav === 'close' ? 'x' : p.nav === 'down' ? 'chevronDown' : 'back', label: p.navLabel || (p.nav === 'close' ? 'Close' : 'Back'), onClick: p.onNav }) : null;
    var title = h('h1', { className: cx('crl-topbar-title', large && 'crl-topbar-fade') }, p.title, two ? h('span', { className: 'crl-topbar-sub' }, p.subtitle) : null);
    var bar = h('header', { className: cx('crl-topbar', two && 'crl-topbar-two', large && 'crl-topbar-clear', p.lifted && 'crl-topbar-lift') },
      nav, title, h('span', { style: { display: 'flex', alignItems: 'center' } }, p.actions || null));
    return large ? h(React.Fragment, null, bar, p.lifted ? null : h('p', { className: 'crl-bigtitle', 'aria-hidden': true }, p.title)) : bar;
  }

  function NavigationBar(p) {
    return h('nav', { className: 'crl-navbar', 'aria-label': p.label || 'Main' }, (p.items || []).map(function (it) {
      var on = it.value === p.value;
      return h('button', { key: it.value, type: 'button', className: 'crl-tab', 'aria-current': on ? 'page' : undefined, onClick: function () { p.onChange && p.onChange(it.value); } },
        h('span', { className: 'crl-tab-pill' }, h(Icon, { name: it.icon, size: 24 })), h('span', { className: 'crl-tab-label' }, it.label));
    }));
  }

  function SearchField(p) {
    var rest = omit(p, ['className', 'onClear']);
    return h('label', { className: cx('crl-field', !(p.value && p.onClear) && 'crl-field-nobtn', p.className) }, h(Icon, { name: 'search', size: 20 }),
      h('input', Object.assign({ type: 'search', 'aria-label': p.placeholder || 'Search' }, rest)),
      p.value && p.onClear ? h(IconButton, { icon: 'x', label: 'Clear search', onClick: p.onClear }) : null);
  }

  function Chip(p) {
    var rest = omit(p, ['icon', 'selected', 'className', 'children']);
    return h('button', Object.assign({ type: 'button', 'aria-pressed': p.selected == null ? undefined : !!p.selected }, rest, { className: cx('crl-chip', p.icon && 'crl-chip-icon', p.className) }),
      p.icon ? h(Icon, { name: p.icon, size: 18 }) : null, p.children);
  }

  function SegmentedControl(p) {
    var s = React.useState(p.value != null ? p.value : (p.options[0] && p.options[0].value)), val = p.value != null ? p.value : s[0];
    return h('div', { className: 'crl-seg', role: 'group', 'aria-label': p.label },
      p.options.map(function (o) {
        return h('button', { key: o.value, type: 'button', 'aria-pressed': o.value === val, onClick: function () { s[1](o.value); p.onChange && p.onChange(o.value); } },
          o.label, o.count ? h('span', { className: 'crl-seg-n' }, ' ' + o.count) : null);
      }));
  }

  // A whole row is the switch: title, optional caption, the 52x32 track at the end.
  function Switch(p) {
    var s = React.useState(!!p.checked), on = p.onChange ? !!p.checked : s[0];
    var track = h('span', { className: cx('crl-switch', on && 'crl-switch-on'), 'aria-hidden': true }, h('i'));
    if (!p.label) return h('button', { type: 'button', role: 'switch', 'aria-checked': on, 'aria-label': p.ariaLabel, className: 'crl-iconbtn crl-switch-row', style: { width: 'auto', borderRadius: 'var(--radius-full)' }, onClick: function () { s[1](!on); p.onChange && p.onChange(!on); } }, track);
    return h('button', { type: 'button', role: 'switch', 'aria-checked': on, className: 'crl-listrow crl-switch-row', onClick: function () { s[1](!on); p.onChange && p.onChange(!on); } },
      h('span', { className: 'crl-listrow-main' }, h('span', { className: 'crl-listrow-title' }, p.label), p.supporting ? h('span', { className: 'crl-listrow-sub' }, p.supporting) : null), track);
  }

  // Informational sheets get a Close button; forms get a footer (Cancel / Save, a danger text action on the left).
  function BottomSheet(p) {
    var close = p.onClose ? h(IconButton, { icon: 'x', label: 'Close', onClick: p.onClose }) : null;
    return h('div', { className: 'crl-sheet', role: 'dialog', 'aria-modal': true, 'aria-label': p.title },
      h('div', { className: 'crl-sheet-handle', 'aria-hidden': true }),
      p.title ? h('div', { className: 'crl-sheet-head' }, h('div', { className: 'crl-sheet-hrow' }, h('h2', null, p.title), close), p.description ? h('p', null, p.description) : null) : null,
      p.children ? h('div', { className: p.flush ? undefined : 'crl-sheet-body' }, p.children) : null,
      p.footer ? h('div', { className: 'crl-sheet-foot' }, p.footer) : null);
  }

  function Snackbar(p) {
    return h('div', { className: 'crl-snack', role: 'status' }, h('span', null, p.message), p.actionLabel ? h('button', { type: 'button', onClick: p.onAction }, p.actionLabel) : null);
  }

  function TonalCard(p) {
    return h('div', { className: cx('crl-tonal', p.size === 'lg' && 'crl-tonal-lg') },
      h('div', { className: 'crl-tonal-top' }, p.icon ? h(Icon, { name: p.icon, size: 24 }) : null,
        h('div', { className: 'crl-tonal-text' }, h('span', { className: 'crl-tonal-title' }, p.title), p.supporting ? h('span', { className: 'crl-tonal-sub' }, p.supporting) : null),
        p.action || null),
      p.progress != null ? h(ProgressBar, { value: p.progress, label: p.progressLabel || 'Progress' }) : null,
      p.children || null);
  }

  function MiniPlayer(p) {
    var s = React.useState(!!p.playing), playing = s[0];
    var sub = [p.chapter, p.remaining].filter(Boolean).join(' · ');
    return h('div', { className: 'crl-mini' },
      h('button', { type: 'button', className: 'crl-mini-open', 'aria-label': 'Open player, ' + p.title, onClick: p.onOpen }),
      h(BookCover, { src: p.cover, title: p.title, size: 'xs' }),
      h('div', { className: 'crl-mini-text' }, h('b', null, p.title), sub ? h('span', null, sub) : null),
      h(IconButton, { icon: 'back30', label: 'Back 30 seconds' }),
      h(IconButton, { icon: playing ? 'pause' : 'play', iconSize: 26, label: playing ? 'Pause' : 'Play', onClick: function () { s[1](!playing); p.onToggle && p.onToggle(!playing); } }),
      h('span', { className: 'crl-mini-prog', 'aria-hidden': true }, h('span', { style: { width: Math.max(0, Math.min(1, p.progress || 0)) * 100 + '%' } })));
  }

  // The body of the cost-approval sheet: the estimate, a warning when it matters, what leaves the server, then the actions.
  function CostApproval(p) {
    return h('div', { className: 'crl-cost', role: 'group', 'aria-label': p.title },
      h('div', { className: 'crl-cost-hero' }, h('span', { className: 'crl-cost-over' }, p.estimateLabel || 'Estimated cost'), h('span', { className: 'crl-cost-amount' }, p.estimate), p.detail ? h('span', { className: 'crl-cost-detail' }, p.detail) : null),
      p.note ? h('div', { className: 'crl-callout crl-callout-warn' }, h(Icon, { name: 'alert', size: 18 }), h('span', null, p.note)) : null,
      p.info ? h('div', { className: 'crl-callout crl-callout-info' }, h(Icon, { name: 'info', size: 18 }), h('span', null, p.info)) : null,
      h('div', { className: 'crl-btn-row' }, h(Button, { onClick: p.onDecline }, p.declineLabel || 'Cancel'), h(Button, { variant: 'primary', onClick: p.onApprove }, p.approveLabel || 'Approve')));
  }

  function LibrarianMessage(p) {
    if (p.role === 'you') return h('div', { className: 'crl-msg-you' }, p.children);
    return h('div', { className: 'crl-msg-lib' },
      h('span', { className: 'crl-msg-name' }, h(Icon, { name: 'sparkle', size: 16 }), p.name || 'Carrel'),
      h('div', null, p.children),
      p.citations && p.citations.length ? h('div', { className: 'crl-msg-cites' }, p.citations.map(function (c, i) {
        return h('a', { key: i, className: 'crl-cite', href: c.href || '#' }, h(Icon, { name: 'book', size: 18 }), c.label);
      })) : null);
  }

  function Flashcard(p) {
    var s = React.useState(!!p.revealed), shown = s[0];
    var grades = p.grades || [{ label: 'Again', next: '10 min' }, { label: 'Hard', next: '1 day' }, { label: 'Good', next: '3 days' }, { label: 'Easy', next: '6 days' }];
    return h('div', { className: 'crl-card' },
      h('div', { className: 'crl-card-face' },
        h('span', { className: 'crl-card-over' }, 'Question'),
        h('span', { className: 'crl-card-q' }, p.front),
        shown ? h('div', { className: 'crl-card-a' }, h('span', { className: 'crl-card-over crl-card-over-a' }, 'Answer'), h('span', null, p.back)) : null,
        p.source ? h('span', { className: 'crl-card-src' }, h(Icon, { name: 'book', size: 16 }), p.source) : null),
      shown ? h('div', { className: 'crl-card-grades' }, grades.map(function (g) {
        return h('button', { key: g.label, type: 'button', className: 'crl-grade', onClick: function () { p.onGrade && p.onGrade(g.label); } }, g.label, h('small', null, g.next));
      })) : h('button', { type: 'button', className: 'crl-card-show', onClick: function () { s[1](true); } }, 'Show answer'));
  }

  // Typographic sample covers for mockups (the prototype's placeholders): a flat field, the title in Literata 600,
  // the author under a rule. opts.noAuthor drops the author; opts.small draws the title's initial only (for 32-40px thumbs).
  function sampleCover(title, author, bg, ink, opts) {
    opts = opts || {};
    var esc = function (s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var svg;
    if (opts.small) {
      var ini = esc(String(title).replace(/^The /, '').charAt(0));
      svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="' + bg + '"/><text x="100" y="196" text-anchor="middle" font-family="Literata, Georgia, serif" font-weight="600" font-size="150" fill="' + ink + '">' + ini + '</text><rect x="76" y="248" width="48" height="5" fill="' + ink + '" opacity="0.8"/></svg>';
    } else {
      var words = esc(title).split(' '), lines = [], cur = '';
      words.forEach(function (w) { if ((cur + ' ' + w).trim().length > 12 && cur) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w; });
      lines.push(cur.trim());
      var t = lines.map(function (l, i) { return '<text x="18" y="' + (46 + i * 25) + '" font-family="Literata, Georgia, serif" font-weight="600" font-size="21" fill="' + ink + '">' + l + '</text>'; }).join('');
      var foot = opts.noAuthor ? '<rect x="18" y="262" width="36" height="3" fill="' + ink + '"/>' :
        '<rect x="18" y="248" width="32" height="2" fill="' + ink + '"/><text x="18" y="274" font-family="Instrument Sans, Helvetica, Arial, sans-serif" font-size="13" fill="' + ink + '" opacity="0.85">' + esc(author) + '</text>';
      svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="' + bg + '"/>' + t + foot + '</svg>';
    }
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // The Carrel mark: a nook (the C) holding a 2:3 cover. 48-unit grid; see the Logo README.
  var MARK_C = 'M35 12H20a7 7 0 0 0-7 7v10a7 7 0 0 0 7 7h15';
  var WORDMARK = 'M391 10Q314.333251953125 10.0 249.49984741210938 -17.5Q184.66644287109375 -45.0 136.99972534179688 -94.83334350585938Q89.3330078125 -144.66668701171875 62.9996337890625 -212.8333740234375Q36.666259765625 -281.00006103515625 36.666259765625 -362.00006103515625Q36.666259765625 -443.00006103515625 62.666290283203125 -510.1667175292969Q88.66632080078125 -577.3333740234375 136.1663818359375 -626.8333740234375Q183.66644287109375 -676.3333740234375 248.49984741210938 -703.1666870117188Q313.333251953125 -730.0 390.66668701171875 -730.0Q477.00018310546875 -730.0 546.1669921875 -695.9999694824219Q615.3338012695312 -661.9999389648438 659.5005493164062 -600.3332214355469Q703.6672973632812 -538.66650390625 713.6672973632812 -455.999755859375H586.3325805664062Q573.6658935546875 -536.99951171875 520.8327331542969 -580.499267578125Q467.99957275390625 -623.9990234375 391.66668701171875 -623.9990234375Q325.33367919921875 -623.9990234375 275.0005798339844 -592.1658630371094Q224.66748046875 -560.3327026367188 196.6676025390625 -501.83294677734375Q168.667724609375 -443.33319091796875 168.667724609375 -362.666748046875Q168.667724609375 -281.3336181640625 197.00094604492188 -221.50048828125Q225.33416748046875 -161.6673583984375 276.0006103515625 -128.83416748046875Q326.66705322265625 -96.0009765625 392.666748046875 -96.0009765625Q466.99951171875 -96.0009765625 520.1659851074219 -139.33404541015625Q573.3324584960938 -182.6671142578125 586.9992065429688 -263.33355712890625H715.6672973632812Q703.667236328125 -180.66680908203125 659.1671447753906 -119.00009155273438Q614.6670532226562 -57.3333740234375 545.8335876464844 -23.66668701171875Q477.0001220703125 10.0 391 10ZM1097.999755859375 0.0Q1092.6663818359375 -20.33343505859375 1090.4996948242188 -44.33349609375Q1088.3330078125 -68.33355712890625 1088.3330078125 -101.6668701171875H1083.9996948242188V-343.66680908203125Q1083.9996948242188 -383.666259765625 1061.4998168945312 -404.4993896484375Q1038.9999389648438 -425.33251953125 992.6669921875 -425.33251953125Q948.000732421875 -425.33251953125 921.5009765625 -408.8327331542969Q895.001220703125 -392.33294677734375 889.0011596679688 -361.33331298828125H767.9998168945312Q776.333251953125 -431.9998779296875 836.0 -475.99993896484375Q895.666748046875 -520.0 997.0003662109375 -520.0Q1102.0006713867188 -520.0 1156.0009155273438 -472.333251953125Q1210.0011596679688 -424.66650390625 1210.0011596679688 -333.3331298828125V-101.6668701171875Q1210.0011596679688 -77.66680908203125 1213.3345031738281 -52.83343505859375Q1216.6678466796875 -28.00006103515625 1223.6679077148438 0.0ZM920.9996948242188 10.0Q843.999755859375 10.0 798.4997863769531 -28.5Q752.9998168945312 -67.0 752.9998168945312 -131.99993896484375Q752.9998168945312 -201.66668701171875 803.9999694824219 -243.00015258789062Q855.0001220703125 -284.3336181640625 948.3336181640625 -298.000244140625L1106.9996948242188 -322.00006103515625V-241.9996337890625L969.0005493164062 -220.66644287109375Q923.6675415039062 -213.66650390625 901.3344116210938 -195.99993896484375Q879.0012817382812 -178.3333740234375 879.0012817382812 -146.3336181640625Q879.0012817382812 -116.667236328125 899.8344421386719 -101.33404541015625Q920.6676025390625 -86.0008544921875 958.00048828125 -86.0008544921875Q1011.666748046875 -86.0008544921875 1047.8332214355469 -113.16741943359375Q1083.9996948242188 -140.333984375 1083.9996948242188 -179.33367919921875L1097.6663818359375 -102.33349609375Q1077.666259765625 -47.3333740234375 1032.1662902832031 -18.66668701171875Q986.6663208007812 10.0 920.9996948242188 10.0ZM1322.666259765625 0.0V-510.0H1445.667724609375V-386.6668701171875H1449.3343505859375V0.0ZM1449.3343505859375 -266.0 1436.3343505859375 -387.0Q1454.3343505859375 -452.0 1497.0009155273438 -486.0Q1539.66748046875 -520.0 1600.3341674804688 -520.0Q1621.3340454101562 -520.0 1630.3340454101562 -516.0V-396.99871826171875Q1625.3340454101562 -398.99871826171875 1616.3340454101562 -399.49871826171875Q1607.3340454101562 -399.99871826171875 1594.3340454101562 -399.99871826171875Q1521.0007934570312 -399.99871826171875 1485.1675720214844 -367.83245849609375Q1449.3343505859375 -335.66619873046875 1449.3343505859375 -266.0ZM1697.666259765625 0.0V-510.0H1820.667724609375V-386.6668701171875H1824.3343505859375V0.0ZM1824.3343505859375 -266.0 1811.3343505859375 -387.0Q1829.3343505859375 -452.0 1872.0009155273438 -486.0Q1914.66748046875 -520.0 1975.3341674804688 -520.0Q1996.3340454101562 -520.0 2005.3340454101562 -516.0V-396.99871826171875Q2000.3340454101562 -398.99871826171875 1991.3340454101562 -399.49871826171875Q1982.3340454101562 -399.99871826171875 1969.3340454101562 -399.99871826171875Q1896.0007934570312 -399.99871826171875 1860.1675720214844 -367.83245849609375Q1824.3343505859375 -335.66619873046875 1824.3343505859375 -266.0ZM2291.3335571289062 10.0Q2210.3333129882812 10.0 2149.66650390625 -23.83331298828125Q2088.9996948242188 -57.6666259765625 2055.332977294922 -117.6666259765625Q2021.666259765625 -177.6666259765625 2021.666259765625 -255.6666259765625Q2021.666259765625 -334.33331298828125 2055.1663208007812 -393.83331298828125Q2088.6663818359375 -453.33331298828125 2148.9998168945312 -486.6666564941406Q2209.333251953125 -520.0 2288.666748046875 -520.0Q2365.000244140625 -520.0 2421.167022705078 -488.33331298828125Q2477.3338012695312 -456.6666259765625 2508.167205810547 -399.99993896484375Q2539.0006103515625 -343.333251953125 2539.0006103515625 -266.66656494140625Q2539.0006103515625 -252.66644287109375 2538.167266845703 -240.66635131835938Q2537.3339233398438 -228.666259765625 2535.3339233398438 -216.99957275390625H2100.33349609375V-305.33355712890625H2438.3324584960938L2412.3324584960938 -281.0006103515625Q2412.3324584960938 -353.0 2379.166015625 -389.166259765625Q2345.9995727539062 -425.33251953125 2287.3333740234375 -425.33251953125Q2222.6670532226562 -425.33251953125 2185.5006713867188 -381.1661071777344Q2148.3342895507812 -336.99969482421875 2148.3342895507812 -253.9998779296875Q2148.3342895507812 -171.66680908203125 2185.5006713867188 -128.16714477539062Q2222.6670532226562 -84.66748046875 2292.0001220703125 -84.66748046875Q2332.3331909179688 -84.66748046875 2361.9996337890625 -99.83395385742188Q2391.6660766601562 -115.00042724609375 2405.9993286132812 -146.33349609375H2525.333984375Q2500.333984375 -73.666748046875 2440.5006103515625 -31.8333740234375Q2380.667236328125 10.0 2291.3335571289062 10.0ZM2617.666259765625 0.0V-720.0H2744.3343505859375V0.0Z';
  function markParts(c, s) {
    return [h('path', { key: 'c', d: MARK_C, fill: 'none', stroke: c, strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('rect', { key: 's', x: 21, y: 18, width: 8, height: 12, rx: 1.5, fill: s })];
  }
  function Logo(p) {
    var variant = p.variant || 'lockup', size = p.size || 28, mono = p.tone === 'mono';
    var c = mono ? 'currentColor' : 'var(--text)', s = mono ? 'currentColor' : 'var(--accent)';
    var a = { className: cx('crl-logo', p.className), role: 'img', 'aria-label': p.label || 'Carrel', height: size };
    if (variant === 'icon') return h('svg', Object.assign(a, { viewBox: '0 0 48 48', width: size }),
      h('rect', { width: 48, height: 48, rx: 11, fill: '#1d6b57' }), markParts('#ffffff', '#ffffff'));
    if (variant === 'mark') return h('svg', Object.assign(a, { viewBox: '10 10 28 28', width: size }), markParts(c, s));
    return h('svg', Object.assign(a, { viewBox: '10 10 111.18 28', width: Math.round(size * 3.9707) }), markParts(c, s),
      h('path', { transform: 'translate(46 33.5) scale(0.026389)', fill: c, d: WORDMARK }));
  }


  window.Carrel = Object.assign(window.Carrel || {}, { Icon: Icon, Button: Button, IconButton: IconButton, Fab: Fab, Badge: Badge, ProgressBar: ProgressBar, SeekSlider: SeekSlider, BookCover: BookCover, ListRow: ListRow, GroupLabel: GroupLabel, BookRow: BookRow, Shelf: Shelf, TopAppBar: TopAppBar, NavigationBar: NavigationBar, SearchField: SearchField, Chip: Chip, SegmentedControl: SegmentedControl, Switch: Switch, BottomSheet: BottomSheet, Snackbar: Snackbar, TonalCard: TonalCard, MiniPlayer: MiniPlayer, CostApproval: CostApproval, LibrarianMessage: LibrarianMessage, Flashcard: Flashcard, Logo: Logo, sampleCover: sampleCover });
})();