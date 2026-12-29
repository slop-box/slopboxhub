# Limit player names to 10 characters

Long names overflow TV lists and scoreboards.

- Name box: `maxlength="10"`.
- Server: trim and cut to 10 too, since a request can skip the phone page: `Array.from(name.trim()).slice(0, 10).join('')`.
- Check that `WWWWWWWWWW` fits everywhere a name shows: TV lists, scoreboards, phone headers.

Rule: 20 in [GAME_CONTRACT](https://github.com/slop-box/slopboxhub/blob/main/GAME_CONTRACT.md#players).
