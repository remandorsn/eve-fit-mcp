# eve-fit-mcp

[English](README.md) | **Русский**

MCP-сервер для подбора фитингов EVE Online. Позволяет вашему AI-агенту подбирать реальные модули, проверять фит на лимиты фитинга и считать настоящие цифры вместо выдуманных.

Работает на официальных данных CCP (SDE) и живых ценах рынка.

## Инструменты

| Инструмент | Что делает |
|------------|------------|
| `eve_search_items` | Найти предметы (корабли, модули, риги, заряды, дроны) по названию → typeId |
| `eve_get_item` | Полный дамп атрибутов предмета: CPU/PWG, слоты, урон, резисты, требования скиллов |
| `eve_evaluate_fit` | Проверить фит и посчитать статы: лимиты фитинга, DPS по группам оружия и дронам, EHP по типам урона, резисты, реген щита, стабильность конденсатора, скорость/альигн |
| `eve_price_fit` | Цены Jita 4-4 (min sell / max buy), кэш ~30 минут |

Скиллы считаются All-5, если не переопределить параметром `skills`.

## Требования

- [Node.js](https://nodejs.org) **22.5 или новее** (любой актуальный LTS подойдёт)
- [git](https://git-scm.com)
- Любой агент с поддержкой MCP: OpenCode, Claude Code, Codex и т.д.

## Установка

### Лёгкий путь: пусть агент сделает всё сам

Вставьте это своему агенту:

```
Установи MCP-сервер с https://github.com/remandorsn/eve-fit-mcp:
1. git clone https://github.com/remandorsn/eve-fit-mcp.git ~/eve-fit-mcp
2. cd ~/eve-fit-mcp && npm install && npm run build
3. Зарегистрируй его в своём конфиге как локальный MCP-сервер с именем "eve-fit":
   command: node, args: [~/eve-fit-mcp/dist/index.js]  (используй абсолютный путь)
При первом старте сервер сам скачает EVE SDE (~100 МБ, несколько минут).
После установки проверь, что всё работает: найди "Rifter" через eve_search_items.
```

### Ручная установка

```bash
git clone https://github.com/remandorsn/eve-fit-mcp.git
cd eve-fit-mcp
npm install
npm run build
```

**Примечание:** при первом старте сервер сам скачает и импортирует EVE SDE в `data/` (~100 МБ, несколько минут) — от вас ничего не требуется. Чтобы обновить данные после патча игры, запустите `npm run sde:update`.

Затем укажите клиенту команду `node <путь-к-репо>/dist/index.js`:

#### OpenCode

`opencode.json` в проекте (или глобальный конфиг):

```json
{
  "mcp": {
    "eve-fit": {
      "type": "local",
      "command": ["node", "/абсолютный/путь/к/eve-fit-mcp/dist/index.js"]
    }
  }
}
```

#### Claude Code

```bash
claude mcp add eve-fit -- node /абсолютный/путь/к/eve-fit-mcp/dist/index.js
```

или файл `.mcp.json` в корне проекта:

```json
{
  "mcpServers": {
    "eve-fit": { "command": "node", "args": ["/абсолютный/путь/к/eve-fit-mcp/dist/index.js"] }
  }
}
```

#### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.eve-fit]
command = "node"
args = ["/абсолютный/путь/к/eve-fit-mcp/dist/index.js"]
```

#### Любой другой MCP-клиент

Сервер работает по стандартному MCP через stdio, поэтому подойдёт любой клиент с JSON-конфигом:

```json
{ "command": "node", "args": ["/абсолютный/путь/к/eve-fit-mcp/dist/index.js"] }
```

## Примеры запросов

- «Собери фиты на Rifter под 15 млн ISK, нужно 80+ DPS»
- «Сравни Изтар на тяжёлых дронах и VNI для Абиссали: EHP, DPS и цена»
- «Посчитай стоимость этого фита на Hyperion в Джите и предложи дешёвые аналоги модулей»

## Разработка

```bash
npm test          # unit + интеграционные тесты движка dogma
npm run dev       # запуск сервера из исходников (tsx)
npm run sde:update
```

## Лицензия

[MIT](LICENSE)
