# Локальный релиз установщика LidFly для Codex

В этом репозитории нет активных GitHub Actions. Сборка, тесты, подпись,
notarization и проверка выполняются на локальных компьютерах. GitHub получает
только полностью готовые файлы через GitHub CLI и не расходует Actions minutes.

Документ не разрешает сам по себе commit, push, создание tag, GitHub Release,
копирование в `direct-mcp` или production deploy. Для этих действий нужна прямая
команда пользователя.

## Как теперь работает CI

Главная проверка запускается локально на машине разработчика:

```sh
cd installer
npm run ci:local
```

Команда устанавливает точные npm dependencies, дважды собирает plugin bundle и
проверяет его детерминированность, запускает format/type/project/version/Rust
checks, Node/Rust tests, компилирует native development application и отклоняет
случайно отслеживаемые секреты и бинарные artifacts.

Перед commit и push эта команда обязательна. Push и pull request ничего не
запускают на GitHub. Активных файлов в `.github/workflows/` быть не должно;
пояснение хранится в `.github/workflows.disabled/README.md` по схеме Glas.

## Версия и чистый source

Версии независимы:

- `installer_version` совпадает в `installer/package.json`, root entry `package-lock.json`,
  `tauri.conf.json`, `Cargo.toml`, package entry `Cargo.lock` и `releases/<installer_version>.json`;
- `plugin_version` совпадает в `plugins/lidfly/.codex-plugin/plugin.json`,
  embedded `plugin-bundle-files.json` и `plugin-releases/<plugin_version>.json`.

Installer release использует tag `installer-vX.Y.Z`. Plugin content release
использует отдельный tag `plugin-vX.Y.Z`. Legacy tags `v1.0.x` и `v1.1.0`
не переписываются.

В installer metadata schema 2 дополнительно фиксируется embedded plugin version.
Она не обязана совпадать с installer version.

Обычный `npm run version:check` допускает, что marketplace уже ушёл вперёд
content-only patch-версиями. Release-команды используют
`npm run version:check -- --installer-build`: он требует точного совпадения
текущего plugin snapshot с `embeddedPlugin.version` и не позволяет пересобрать
старую версию installer с новыми байтами плагина.

Синхронно проверяются:

- `installer/src-tauri/tauri.conf.json`;
- tag `installer-vX.Y.Z` и имена installer release files.

Платформы собираются из одного и того же уже согласованного tag. Если основной
checkout содержит пользовательские изменения, release выполняется в отдельном
чистом worktree, не затрагивая их:

```sh
RELEASE_ROOT="$(mktemp -d)"
RELEASE_WORKTREE="$RELEASE_ROOT/source"
git worktree add --detach "$RELEASE_WORKTREE" installer-vX.Y.Z
cd "$RELEASE_WORKTREE/installer"
npm run ci:local
```

## Локальные ключи

Updater keypair относится только к `LidFly Plugin Lapki`. Local release
не читает GitHub secrets: private key и password не добавляются в Git, artifacts
или shell history. Public key не является секретом, но обе платформы обязаны
использовать один и тот же файл.

Рекомендуемые защищённые локальные файлы:

```text
$USERPROFILE/.tauri/lidfly-codex-installer-updater.key       # Windows
$USERPROFILE/.tauri/lidfly-codex-installer-updater.key.pub

локальный каталог ~/.tauri с правами 600                   # macOS
lidfly-codex-installer-updater.key
lidfly-codex-installer-updater.key.pub
```

На macOS password может лежать в login Keychain как generic password:

```text
service: ru.lidfly.codex-plugin-installer.updater-key
account: имя локального пользователя
```

Скрипт сначала читает `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` из environment, а
при его отсутствии получает password из этого Keychain item без печати.

Для Apple notarization используется сохранённый keychain profile
`glas-notary`. Поэтому `APPLE_ID` и app-specific password не нужно экспортировать
или хранить в репозитории: `notarytool` читает их из Keychain. Доступ проверяется
без раскрытия значений:

```sh
xcrun notarytool history --keychain-profile glas-notary
security find-identity -v -p codesigning
```

Windows следует схеме Glas: EXE намеренно не имеет Authenticode. Переменные
`WINDOWS_CERTIFICATE*` не нужны. Detached Tauri updater signature защищает
обновление, но первоначально скачанный EXE остаётся для SmartScreen приложением
неизвестного издателя.

## Локальная сборка macOS

На Mac должны быть Node 22, Rust stable, targets `aarch64-apple-darwin` и
`x86_64-apple-darwin`, Developer ID Application certificate и профиль
`glas-notary`.

```sh
cd installer
export APPLE_SIGNING_IDENTITY='<SHA-1 Developer ID Application certificate>'
export APPLE_TEAM_ID='<Apple team id>'
export NOTARYTOOL_PROFILE='glas-notary'
export TAURI_SIGNING_PRIVATE_KEY_PATH='/protected/path/lidfly-codex-installer-updater.key'
export TAURI_UPDATER_PUBLIC_KEY_PATH='/protected/path/lidfly-codex-installer-updater.key.pub'
export LIDFLY_PLUGIN_CONTENT_PUBLIC_KEY_BASE64='<base64 raw 32-byte Ed25519 public key>'

npm run release:macos:local -- X.Y.Z /absolute/output/X.Y.Z/macos
```

Скрипт локально:

1. собирает universal app с `x86_64` и `arm64`;
2. подписывает Developer ID и включает hardened runtime;
3. отправляет app в Apple через локальный `glas-notary`, затем stapling;
4. заново создаёт updater archive из stapled app и подписывает его updater key;
5. создаёт, подписывает, notarizes и staples финальный DMG;
6. проверяет `codesign`, Gatekeeper, stapling, обе архитектуры и updater signature;
7. сохраняет три macOS файла, `apple-evidence.json` и bundle metadata.

## Локальная сборка Windows

Предпочтительный вариант — локальный Windows x64 компьютер или локальная
Windows VM. Нужны Node 22, Rust stable, `x86_64-pc-windows-msvc`, Visual Studio
Build Tools и NSIS prerequisites Tauri.

В PowerShell из чистого checkout того же tag:

```powershell
cd installer
$env:TAURI_SIGNING_PRIVATE_KEY_PATH = 'C:\protected\lidfly-codex-installer-updater.key'
$env:TAURI_UPDATER_PUBLIC_KEY_PATH = 'C:\protected\lidfly-codex-installer-updater.key.pub'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '<read from local secret storage>'
$env:LIDFLY_PLUGIN_CONTENT_PUBLIC_KEY_BASE64 = '<base64 raw 32-byte Ed25519 public key>'

npm run ci:local
npm run release:windows:local -- -Version X.Y.Z -ArtifactsDir C:\release\X.Y.Z\windows
```

Скрипт собирает NSIS для `x86_64-pc-windows-msvc`, проверяет AMD64 application
payload, требует `Get-AuthenticodeSignature = NotSigned`, проверяет updater
signature и сохраняет Windows evidence. Mac и Windows bundle metadata должны
совпасть byte-for-byte.

Если локальной Windows VM нет, Tauri официально допускает менее проверенный
MSVC/NSIS cross-build на macOS через `cargo-xwin`. Это не GNU-подмена: target
остаётся `x86_64-pc-windows-msvc`. Однократная подготовка Mac:

```sh
brew install llvm nsis
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
```

Локальная cross-сборка:

```sh
cd installer
export TAURI_SIGNING_PRIVATE_KEY_PATH='/protected/path/lidfly-codex-installer-updater.key'
export TAURI_UPDATER_PUBLIC_KEY_PATH='/protected/path/lidfly-codex-installer-updater.key.pub'
export LIDFLY_PLUGIN_CONTENT_PUBLIC_KEY_BASE64='<base64 raw 32-byte Ed25519 public key>'

npm run release:windows:cross-local -- X.Y.Z /absolute/output/X.Y.Z/windows
```

Скрипт использует LLVM linker/resource compiler, NSIS и Microsoft SDK из
защищённого локального `cargo-xwin` cache. Отсутствие Authenticode проверяется
напрямую по пустому PE Security Directory, независимо от PowerShell. Перед
публикацией cross-built EXE всё равно запускается на чистой реальной Windows x64.

## Обязательные пять файлов

Для версии `X.Y.Z`:

```text
LidFly Plugin Lapki_X.Y.Z_universal.dmg
LidFly Plugin Lapki_X.Y.Z_universal.app.tar.gz
LidFly Plugin Lapki_X.Y.Z_universal.app.tar.gz.sig
LidFly Plugin Lapki_X.Y.Z_x64-setup.exe
LidFly Plugin Lapki_X.Y.Z_x64-setup.exe.sig
```

## Сборка общего handoff

Каталоги с двух локальных машин объединяются в новый пустой каталог:

```sh
cd installer
npm run release:assemble -- \
  --version X.Y.Z \
  --macos-dir /absolute/output/X.Y.Z/macos \
  --windows-dir /absolute/output/X.Y.Z/windows \
  --output-dir /absolute/output/X.Y.Z/final
```

Затем из чистого tagged worktree выполняется строгая проверка и создаются
`SHA256SUMS.txt` и `release-handoff.json`:

```sh
export TAURI_UPDATER_PUBLIC_KEY="$(< /protected/path/lidfly-codex-installer-updater.key.pub)"
npm run release:verify -- \
  --version X.Y.Z \
  --artifacts-dir /absolute/output/X.Y.Z/final \
  --evidence /absolute/output/X.Y.Z/final/signing-evidence.json

npm run release:handoff -- \
  --version X.Y.Z \
  --tag installer-vX.Y.Z \
  --artifacts-dir /absolute/output/X.Y.Z/final \
  --evidence /absolute/output/X.Y.Z/final/signing-evidence.json
```

Verifier отклоняет отсутствующий/лишний release filename, пустой файл, неверный
hash, несовпадающий plugin bundle, platform evidence от других bytes и любую
невалидную updater signature. Внутренний каталог `plugin-bundle/` нужен только
для этой локальной проверки и не загружается как отдельный GitHub Release asset.

## GitHub только выкладывает

Перед первым релизом с новым `productName` (`1.4.0`) обязательна отдельная
проверка обновления на реальной Windows x64:

1. установить опубликованную `1.3.0` в режиме `currentUser`;
2. поверх неё запустить собранную `1.4.0` и проверить новый каталог, ярлык и обе
   записи в списке установленных приложений;
3. удалить старую `LidFly Codex Plugin Installer` и убедиться, что новая
   `LidFly Plugin Lapki`, локальный marketplace и папка `LidFly` продолжают
   работать;
4. зафиксировать фактический результат в GitHub Release notes. В notes также
   нужно объяснить пользователям macOS, что после установки нового DMG следует
   удалить старое приложение; обновление через Tauri updater сохраняет прежнее
   имя `.app`.

Без этой Windows-проверки `installer-v1.4.0` не публикуется.
Черновик текста для этого релиза хранится в
`docs/RELEASE-NOTES-INSTALLER-1.4.0.md`; после проверки Windows его нужно
сверить с фактическим поведением и передать в `gh release create` через
`--notes-file`.

После отдельного разрешения готовые файлы загружаются напрямую через GitHub API.
Это не запускает runner:

```sh
FINAL_DIR='/absolute/output/X.Y.Z/final'
gh release create installer-vX.Y.Z \
  --repo Lidfly-LLC/lidfly-plugins \
  --verify-tag \
  --title 'LidFly Plugin Lapki X.Y.Z' \
  --notes 'Release notes' \
  "$FINAL_DIR/LidFly Plugin Lapki_X.Y.Z_universal.dmg" \
  "$FINAL_DIR/LidFly Plugin Lapki_X.Y.Z_universal.app.tar.gz" \
  "$FINAL_DIR/LidFly Plugin Lapki_X.Y.Z_universal.app.tar.gz.sig" \
  "$FINAL_DIR/LidFly Plugin Lapki_X.Y.Z_x64-setup.exe" \
  "$FINAL_DIR/LidFly Plugin Lapki_X.Y.Z_x64-setup.exe.sig" \
  "$FINAL_DIR/SHA256SUMS.txt" \
  "$FINAL_DIR/plugin-bundle-files.json" \
  "$FINAL_DIR/release-handoff.json"
```

GitHub Release не запускает сборку и не исправляет artifacts. Если проверка
провалилась, локально выпускается исправленная новая версия; опубликованные tag
и versioned files не переписываются.

## Handoff в direct-mcp и smoke

После отдельного разрешения дальнейшие действия выполняются по
`../direct-mcp/docs/RUNBOOK-CODEX-PLUGIN-RELEASE.md`: guarded `latest.json`,
атомарная публикация и smoke stable URLs. Tauri source, signing scripts и
embedded bundle в `direct-mcp` не копируются.

До публичного релиза обязательны чистые macOS и Windows profiles: platform
policy, Prepare → verify → `codex://`, установка плагина, OAuth, полный restart,
`subscription_status`, read-only MCP call, Repair/updater/Remove, сохранение
modified/unknown files и Windows path с пробелами/non-ASCII пользователем.

Для контура Claude Desktop дополнительно проверяются: создание папки LidFly,
открытие через `claude://cowork/new` на установленном Claude Desktop,
подключение custom connector `https://tech48.lidfly.ru/mcp/v3` с OAuth, «Use existing
folder» в Cowork, Repair изменённого служебного файла с backup, Remove с
сохранением пользовательских документов и поведение при отсутствующем
Claude Desktop (понятная ошибка handler, папка не откатывается).
