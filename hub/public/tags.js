// The tags a game can list in games.json, and the label the landing page shows for each.
// This file is the one list: the landing page reads it, scripts/check-config.js checks games.json
// against it, and CONTRIBUTING.md (Tags) explains it to game makers. Add a tag here, then document it there.
// Plain ES5 for older TV browsers. In the browser it's window.SlopBoxTags; in Node, require() it.
(function (root) {
  'use strict';

  // Groups in the order their chips show. `one: true` means a game has at most one tag from it,
  // and `required: true` that it must list one.
  var GROUPS = [
    { id: 'tv', one: true, required: true },
    { id: 'phones', one: true, required: true },
    { id: 'extra', one: false },
    { id: 'status', one: true }
  ];

  var FIXED = {
    'tv-required': { group: 'tv', label: 'TV req’d' },
    'tv-optional': { group: 'tv', label: 'TV optional' },
    'no-tv': { group: 'tv', label: 'No TV' },
    'phone-each': { group: 'phones', label: '1 phone per player' },
    'tablet': { group: 'extra', label: 'Tablet req’d' },
    'beta': { group: 'status', label: 'Beta' },
    'incomplete': { group: 'status', label: 'Incomplete' }
  };

  // phones-<n> or phones-<n>-<m>: that many phones in all. The TV and a tablet have their own tags.
  var PHONES_RE = /^phones-([1-9][0-9]?)(?:-([1-9][0-9]?))?$/;

  // { group, label } for a known tag, otherwise null.
  function info(tag) {
    if (typeof tag !== 'string') return null;
    if (Object.prototype.hasOwnProperty.call(FIXED, tag)) return FIXED[tag];
    var m = PHONES_RE.exec(tag);
    if (!m) return null;
    var lo = Number(m[1]), hi = m[2] ? Number(m[2]) : lo;
    if (hi <= lo && m[2]) return null; // "phones-3-2" and "phones-2-2" aren't ranges
    return { group: 'phones', label: (hi > lo ? lo + '–' + hi : lo) + (hi === 1 ? ' phone' : ' phones') + ' total' };
  }

  // A game's tags, known ones only, sorted into group order (then as listed), each with its label.
  function sorted(tags) {
    var out = [];
    GROUPS.forEach(function (g) {
      (tags || []).forEach(function (t) {
        var i = info(t);
        if (i && i.group === g.id) out.push({ tag: t, label: i.label });
      });
    });
    return out;
  }

  // Start New Room opens the TV page unless the game has no TV (GAME_CONTRACT.md, Rooms).
  function startsOnTv(tags) {
    return (tags || []).indexOf('no-tv') < 0;
  }

  // Incomplete games stay off the main list; a button at the bottom of the page shows them.
  function isIncomplete(tags) {
    return (tags || []).indexOf('incomplete') >= 0;
  }

  var api = { GROUPS: GROUPS, FIXED: FIXED, info: info, sorted: sorted, startsOnTv: startsOnTv, isIncomplete: isIncomplete };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SlopBoxTags = api;
})(this);
