# Limit player names to 12 characters

Long names overflow TV lists and scoreboards.

- Name box: `maxlength="12"`.
- Server: trim and cut to 12 too, since a request can skip the phone page: `Array.from(name.trim()).slice(0, 12).join('')`.
- Check that `WWWWWWWWWWWW` fits everywhere a name shows: TV lists, scoreboards, phone headers.

Rule: **Name length** in [CONTRIBUTING](https://github.com/slop-box/slopboxhub/blob/main/CONTRIBUTING.md#b-bring-a-game-you-already-have).
