// Slop Box landing page. Plain ES2017 for older TV browsers: no optional chaining or `??`.
(function () {
  'use strict';

  var list = document.getElementById('games');

  // <domain>/tv is the page for the TV, where rooms start. Phones open <domain>/ and only join rooms,
  // so there each card has just Join Room. A no-tv game still gets Start New Room there, because a
  // phone is the only place it can start one.
  var onTv = /^\/tv\/?$/.test(location.pathname);

  // "I'm a TV" sends a TV that opened <domain>/ to <domain>/tv. Not shown on /tv itself, or on
  // anything that looks like a phone (a phone UA, or a small touch screen).
  var likelyPhone = /iPhone|iPod|Android.+Mobile|Windows Phone|Mobi/i.test(navigator.userAgent) ||
    (window.matchMedia && window.matchMedia('(pointer: coarse) and (max-width: 600px)').matches);
  if (!onTv && !likelyPhone) document.getElementById('tv-link').hidden = false;

  // Each game lives at https://<id>.<this host>.
  function gameUrl(id, page) {
    return location.protocol + '//' + id + '.' + location.host + (page || '/');
  }

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text != null) node.textContent = text;
    return node;
  }

  // A card button's label, in a span that fitLabels can shrink.
  function labeled(node, text) {
    node.appendChild(el('span', { 'class': 'fit' }, text));
    return node;
  }

  // Shrinks the labels in a card's buttons when one doesn't fit on a single line, so the buttons keep
  // their size instead of growing a second line. Every label in the card gets the same size.
  var MIN_SCALE = 0.6;
  function fitLabels(c) {
    var labels = Array.prototype.slice.call(c.actions.querySelectorAll('.fit'));
    labels.forEach(function (l) { l.style.fontSize = ''; });
    var tooWide = function () {
      return labels.some(function (l) {
        var btn = l.parentNode, cs = getComputedStyle(btn);
        var room = btn.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        return room > 0 && l.getBoundingClientRect().width > room;
      });
    };
    var scale = 1;
    while (scale > MIN_SCALE && tooWide()) {
      scale = Math.max(MIN_SCALE, scale - 0.04);
      labels.forEach(function (l) { l.style.fontSize = Math.round(scale * 100) + '%'; });
    }
  }
  function fitAll() { cards.forEach(fitLabels); }
  var fitQueued = false;
  window.addEventListener('resize', function () {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(function () { fitQueued = false; fitAll(); });
  });

  function card(game) {
    var li = el('li', { 'class': 'card' });
    li.appendChild(el('h2', null, game.name || game.id));

    // Tags (tags.js) show as chips after the player count. A games.json from before tags still works:
    // its needsTv decides where Start New Room goes.
    var tags = Array.isArray(game.tags) ? game.tags : [game.needsTv === false ? 'no-tv' : 'tv-required'];
    var chips = el('ul', { 'class': 'chips' });
    if (game.players) chips.appendChild(el('li', null, game.players + ' players'));
    SlopBoxTags.sorted(tags).forEach(function (t) {
      chips.appendChild(el('li', { 'class': 'tag-' + t.tag }, t.label));
    });
    if (game.dev) chips.appendChild(devChips[game.id] = el('li', { 'class': 'dev' }, 'by ' + game.dev));
    li.appendChild(chips);

    if (game.blurb) li.appendChild(el('p', { 'class': 'blurb' }, game.blurb));

    // Rooms (GAME_CONTRACT.md): "Start New Room" opens a fresh room on the device the game starts
    // rooms from (the TV, or a phone for phone-only games). "Join Room" goes into an open one.
    // Start New Room for a TV game shows only on the TV page (/tv).
    var c = { id: game.id, mode: null, count: null };
    c.status = el('p', { 'class': 'rooms', hidden: '' });
    li.appendChild(c.status);

    var actions = el('div', { 'class': 'actions' });
    c.slot = el('div', { 'class': 'join-slot' });
    actions.appendChild(c.slot);
    var startsOnTv = SlopBoxTags.startsOnTv(tags);
    if (onTv || !startsOnTv) {
      actions.appendChild(labeled(el('a', { 'class': 'btn', href: gameUrl(game.id, startsOnTv ? '/tv?new=1' : '/?new=1') }), 'Start New Room'));
    }
    li.appendChild(actions);
    c.actions = actions;

    cards.push(c);
    updateCard(c, null);
    return li;
  }

  // ---------- rooms ----------

  var cards = [];
  var plural = function (n) { return n + (n === 1 ? ' room' : ' rooms') + ' open'; };

  // Puts the right "Join Room" control in the card for `count` open rooms (null: the game didn't say):
  //   0 or null   grayed-out button that can't be selected: no room is known to be open
  //   1           a link: the hub sends the player into the only room
  //   2 or more   a button that turns into a box for the room code
  // An open code box stays open while rooms come and go, unless the last one closes.
  function updateCard(c, count) {
    c.count = count;
    c.status.hidden = !(count > 0);
    c.status.textContent = count > 0 ? plural(count) : '';

    var mode = count > 1 ? 'pick' : count === 1 ? 'link' : 'none';
    if (c.mode === 'typing' && count > 0) return;
    if (mode === c.mode) return;
    var hadFocus = c.slot.contains(document.activeElement);
    c.mode = mode;
    c.slot.textContent = '';

    var btn;
    if (mode === 'none') {
      btn = labeled(el('button', { 'class': 'btn secondary', type: 'button', disabled: '', title: 'No rooms are open yet' }), 'Join Room');
    } else if (mode === 'link') {
      btn = labeled(el('a', { 'class': 'btn secondary', href: '/join?game=' + encodeURIComponent(c.id) }), 'Join Room');
    } else {
      btn = labeled(el('button', { 'class': 'btn secondary', type: 'button' }), 'Join Room');
      btn.addEventListener('click', function () { showCodeBox(c); });
    }
    c.slot.appendChild(btn);
    fitLabels(c);
    if (hadFocus && mode !== 'none') btn.focus();
  }

  function showCodeBox(c) {
    c.mode = 'typing';
    c.slot.textContent = '';
    var form = el('form', { 'class': 'code-form', novalidate: '' });
    var input = el('input', {
      'class': 'code-input', type: 'text', maxlength: '4', placeholder: 'CODE', 'aria-label': 'Room code',
      autocomplete: 'off', autocorrect: 'off', autocapitalize: 'characters', spellcheck: 'false', enterkeyhint: 'go',
    });
    var go = el('button', { 'class': 'btn', type: 'submit' }, 'Go');
    form.appendChild(input);
    form.appendChild(go);
    c.slot.appendChild(form);

    input.addEventListener('input', function () {
      cleanCode(input);
      form.className = 'code-form';
    });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.keyCode !== 27) return;
      e.preventDefault();
      closeCodeBox(c);
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!/^[A-Z]{4}$/.test(input.value)) {
        form.className = 'code-form bad';
        input.focus();
        return;
      }
      location.href = gameUrl(c.id, '/?room=' + input.value);
    });
    input.focus();
  }

  function closeCodeBox(c) {
    c.mode = null;
    var count = c.count;
    updateCard(c, count);
    var btn = c.slot.querySelector('.btn');
    if (btn && !btn.disabled) btn.focus();
  }

  // Keeps a room code box to 4 capital letters.
  function cleanCode(input) {
    var v = input.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    if (v !== input.value) input.value = v;
  }

  // The join form above the games: the hub finds which game has the room, then the player goes to it
  // with their name. Not on the TV page, since players join from phones.
  (function () {
    var form = document.getElementById('join');
    var code = document.getElementById('join-code');
    var name = document.getElementById('join-name');
    var error = document.getElementById('join-error');
    var busy = false;
    form.hidden = onTv;

    function fail(input, message) {
      error.textContent = message;
      if (input) { input.classList.add('bad'); input.focus(); }
    }
    function clear() {
      error.textContent = '';
      code.classList.remove('bad');
      name.classList.remove('bad');
    }
    code.addEventListener('input', function () { cleanCode(code); clear(); });
    name.addEventListener('input', clear);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      clear();
      cleanCode(code);
      var room = code.value, player = name.value.trim();
      if (room.length !== 4) return fail(code, 'Enter the 4-letter room code.');
      if (!player) return fail(name, 'Enter your name.');
      busy = true;
      fetch('/find-room?room=' + room, { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (found) {
          busy = false;
          if (!found.game) return fail(code, found.error);
          location.href = gameUrl(found.game, '/?room=' + room + '&player=' + encodeURIComponent(player));
        })
        .catch(function () { busy = false; fail(null, 'Couldn’t reach Slop Box. Try again.'); });
    });
  })();

  function loadRooms() {
    if (!cards.length || document.hidden) return;
    fetch('/rooms', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (counts) {
        cards.forEach(function (c) {
          var n = counts[c.id];
          updateCard(c, typeof n === 'number' ? n : null);
        });
      })
      .catch(function () { /* keep what's shown; try again next time */ });
  }
  setInterval(loadRooms, 10000);
  document.addEventListener('visibilitychange', loadRooms);

  // A logged-in admin sees devs' names in place of usernames. Check again when the page comes back
  // or now and then, so an open page goes back to usernames after logout or when the login runs out.
  var devChips = {};
  function loadDevs() {
    if (document.hidden) return;
    fetch('/games.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (games) {
        games.forEach(function (g) {
          if (devChips[g.id] && g.dev) devChips[g.id].textContent = 'by ' + g.dev;
        });
      })
      .catch(function () { /* keep what's shown */ });
  }
  setInterval(loadDevs, 60000);
  document.addEventListener('visibilitychange', loadDevs);
  window.addEventListener('pageshow', function (e) { if (e.persisted) loadDevs(); }); // back button

  // Incomplete games: hidden until the button below the "No TV?" note is pressed.
  var incomplete = document.getElementById('incomplete');
  var incompleteList = document.getElementById('incomplete-games');
  var incompleteToggle = document.getElementById('incomplete-toggle');
  incompleteToggle.addEventListener('click', function () {
    var open = incompleteList.hidden;
    incompleteList.hidden = !open;
    incompleteToggle.setAttribute('aria-expanded', String(open));
    incompleteToggle.textContent = (open ? 'Hide' : 'Show') + ' incomplete games';
    if (open) fitAll(); // labels can't be measured while hidden
  });

  function show(games) {
    list.textContent = '';
    cards = [];
    games.forEach(function (g) {
      (SlopBoxTags.isIncomplete(g.tags) ? incompleteList : list).appendChild(card(g));
    });
    if (!list.children.length) list.appendChild(el('li', { 'class': 'note' }, 'No games yet.'));
    incomplete.hidden = !incompleteList.children.length;
    fitAll();
    loadRooms();
  }

  fetch('/games.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(show)
    .catch(function () {
      list.textContent = '';
      list.appendChild(el('li', { 'class': 'note' }, 'Couldn’t load the games. Refresh to try again.'));
    });

  // Party gate banner: open (with time left), closing, or closed with a host login link.
  var banner = document.getElementById('gate');
  function minutesLeft(ts) {
    var mins = Math.max(0, Math.round((ts - Date.now()) / 60000));
    var h = Math.floor(mins / 60), m = mins % 60;
    return h ? h + 'h ' + m + 'm' : m + 'm';
  }
  function showGate(s) {
    banner.className = 'banner ' + s.phase;
    banner.textContent = '';
    if (s.phase === 'open') {
      banner.appendChild(el('strong', null, 'Games are open'));
      banner.appendChild(document.createTextNode(' · ' + minutesLeft(s.openUntil) + ' left'));
    } else if (s.phase === 'grace') {
      banner.appendChild(el('strong', null, 'Games are closing'));
      banner.appendChild(document.createTextNode(' · games in progress can finish'));
    } else {
      banner.appendChild(el('strong', null, 'Games are closed'));
      banner.appendChild(document.createTextNode(' · the host opens them. '));
      banner.appendChild(el('a', { 'class': 'text-link', href: '/admin' }, 'Host login'));
    }
    banner.hidden = false;
  }
  function loadGate() {
    fetch('/status', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(showGate)
      .catch(function () { banner.hidden = true; });
  }
  loadGate();
  setInterval(loadGate, 60000);

  // TV remotes send arrow keys. Move focus to the nearest button in that direction.
  var DIRS = { 37: [-1, 0], 38: [0, -1], 39: [1, 0], 40: [0, 1] };
  var KEYS = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

  function center(node) {
    var r = node.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  document.addEventListener('keydown', function (e) {
    var dir = DIRS[e.keyCode || KEYS[e.key]];
    if (!dir) return;
    // In a text box, left and right move the cursor; up and down still leave it.
    if (dir[0] && document.activeElement && document.activeElement.tagName === 'INPUT') return;
    var items = Array.prototype.slice.call(document.querySelectorAll('.btn:not([disabled]), .text-link, .code-input, .name-input'))
      .filter(function (item) { return item.offsetWidth > 0; }); // hidden ones can't take focus
    if (!items.length) return;
    e.preventDefault();

    var current = document.activeElement;
    if (items.indexOf(current) < 0) { items[0].focus(); return; }

    var from = center(current), best = null, bestScore = Infinity;
    items.forEach(function (item) {
      if (item === current) return;
      var to = center(item);
      var dx = to.x - from.x, dy = to.y - from.y;
      var along = dx * dir[0] + dy * dir[1];        // distance in the pressed direction
      if (along <= 1) return;                        // behind or level with the current button
      var across = Math.abs(dx * dir[1] + dy * dir[0]);
      var score = along + across * 2;                // prefer buttons straight ahead
      if (score < bestScore) { bestScore = score; best = item; }
    });
    if (best) {
      best.focus();
      if (best.scrollIntoView) best.scrollIntoView({ block: 'nearest' });
    }
  });
})();
