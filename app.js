
const STORAGE_KEY = "my-radio-stations";

let stations = [];
let collectionQueue = [];
let previewStation = null;

const player = document.getElementById("player");
const stationList = document.getElementById("station-list");
const nowPlaying = document.getElementById("now-playing");
const form = document.getElementById("station-form");
const playlistFile = document.getElementById("playlist-file");
const importStatus = document.getElementById("import-status");
const collection = document.getElementById("station-collection");
const stationSearch = document.getElementById("station-search");
const stationCount = document.getElementById("station-count");
const filterAll = document.getElementById("filter-all");
const filterFavorites = document.getElementById("filter-favorites");
const genreFilters = document.getElementById("genre-filters");
const playToggle = document.getElementById("play-toggle");
const previousStationButton = document.getElementById("previous-station");
const nextStationButton = document.getElementById("next-station");
const playerStatus = document.getElementById("player-status");
const playingGenre = document.getElementById("playing-genre");
const favoriteButton = document.getElementById("favorite-station");
let favoritesOnly = false;
let selectedGenre = null;
let playbackAttempt = 0;

// Намерение слушать отличается от фактического состояния audio.
let playbackRequested = false;
let playbackState = "idle";
let retryCount = 0;
let retryTimer = null;
let watchdogTimer = null;
let healthySince = null;
const RETRY_DELAYS = [2000, 5000, 10000, 20000, 30000];
const WATCHDOG_MS = 15000;
const STABLE_PLAYBACK_MS = 20000;

// Media Session доступна не во всех браузерах.
const mediaSession = "mediaSession" in navigator ? navigator.mediaSession : null;
const audioSession = navigator.audioSession;
let elementPauseTime = null;
let mediaSessionActive = false;
let mediaMetadataKey = null;
let mediaPlaybackState = null;
let mediaNavigationEnabled = null;

// Проверка адреса
function normalizeUrl(value) {
    try {
        const url = new URL(value);

        if (url.protocol === "http:" || url.protocol === "https:") {
            return url.href;
        }
    } catch {
        return null;
    }

    return null;
}

// Чтение плейлиста

function parsePlaylist(text) {
    const result = [];
    const lines = text.split(/\r?\n/);

    if (lines.some(line => line.trim().startsWith("#EXT-X-"))) {
        throw new Error("Это HLS-поток, а не список радиостанций.");
    }

    let name = "";
    let metadata = {};

    for (const rawLine of lines) {
        const line = rawLine.trim();

        if (line.startsWith("#EXTINF:")) {
            const comma = line.indexOf(",");
            name = comma >= 0 ? line.slice(comma + 1).trim() : "";
            metadata = {};

        } else if (line.startsWith("#MYRADIO:")) {
            const data = JSON.parse(line.slice(9));

            if (typeof data?.genre === "string") {
                metadata.genre = data.genre.trim();
            }

            if (typeof data?.favorite === "boolean") {
                metadata.favorite = data.favorite;
            }

        } else if (line && !line.startsWith("#")) {
            const url = normalizeUrl(line);

            if (url) {
                result.push({
                    name: name || new URL(url).hostname,
                    url,
                    ...metadata
                });
            }

            name = "";
            metadata = {};
        }
    }

    return result;
}


// Добавление станций без дубликатов

function addStations(newStations, restoreSettings = false) {
    let added = 0;
    let updated = 0;
    let duplicates = 0;

    for (const station of newStations) {
        const existing = stations.find(
            item => item.url === station.url
        );

        if (!existing) {
            stations.push(station);
            added++;
            continue;
        }

        let changed = false;

        if (restoreSettings) {
            if (
                typeof station.genre === "string" &&
                (existing.genre || "") !== station.genre
            ) {
                existing.genre = station.genre;
                changed = true;
            }

            if (
                typeof station.favorite === "boolean" &&
                Boolean(existing.favorite) !== station.favorite
            ) {
                existing.favorite = station.favorite;
                changed = true;
            }
        }

        if (changed) {
            updated++;
        } else {
            duplicates++;
        }
    }

    return { added, updated, duplicates };
}

// Сохранение радиостанций
function saveStations() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stations));
}

// Выбранная станция: значение скрытого списка — индекс в массиве.
function selectedStation() {
    if (previewStation) return previewStation;
    return stationList.value === "" ? null : stations[Number(stationList.value)];
}

// Жанры определяются коллекцией, а не фиксированным списком.
function genreOf(station) {
    return station.genre || "Без жанра";
}

function updateFilterButtons() {
    filterAll.setAttribute("aria-pressed", String(!favoritesOnly && selectedGenre === null));
    filterFavorites.setAttribute("aria-pressed", String(favoritesOnly));
    for (const button of genreFilters.children) {
        button.setAttribute("aria-pressed", String(selectedGenre === button.dataset.genre));
    }
}

function renderGenreFilters() {
    const genres = [...new Set(stations.map(genreOf))];
    genres.sort((a, b) => {
        if (a === "Без жанра") return b === a ? 0 : 1;
        if (b === "Без жанра") return -1;
        return a.localeCompare(b, "ru", { sensitivity: "base" });
    });

    // Если последний представитель жанра удалён или изменил жанр,
    // возвращаемся к общему списку.
    if (selectedGenre !== null && !genres.includes(selectedGenre)) {
        selectedGenre = null;
    }

    genreFilters.textContent = "";
    for (const genre of genres) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "filter genre-filter";
        button.dataset.genre = genre;
        button.textContent = genre;
        button.addEventListener("click", () => setFilter(false, genre));
        genreFilters.appendChild(button);
    }
    updateFilterButtons();
}

// Отображение коллекции с поиском и группировкой
function renderCollection() {
    collection.textContent = "";
    const query = stationSearch.value.trim().toLowerCase();
    const groups = new Map();
    const favorites = [];
    collectionQueue = [];

    stations.forEach((station, index) => {
        const genre = genreOf(station);
        if (favoritesOnly && !station.favorite) return;
        if (selectedGenre !== null && genre !== selectedGenre) return;
        if (query && !`${station.name} ${genre}`.toLowerCase().includes(query)) return;

        if (station.favorite) {
            favorites.push({ station, index });
        } else {
            if (!groups.has(genre)) groups.set(genre, []);
            groups.get(genre).push({ station, index });
        }
    });

    function addGroup(title, entries) {
        if (entries.length === 0) return;

        const group = document.createElement("section");
        group.className = "station-group";
        const heading = document.createElement("h3");
        heading.className = "group-title";
        heading.textContent = title;
        group.appendChild(heading);

        for (const { station, index } of entries) {
            // Очередь строится в том же порядке, что и строки на экране.
            collectionQueue.push(station);
            const row = document.createElement("button");
            row.type = "button";
            row.className = "station-row";
            row.dataset.index = String(index);
            row.setAttribute("aria-current", String(!previewStation && stationList.value === String(index)));

            const icon = document.createElement("span");
            icon.className = "station-icon";
            icon.textContent = station.favorite ? "★" : "◉";
            icon.setAttribute("aria-hidden", "true");

            const info = document.createElement("span");
            info.className = "station-text";
            const name = document.createElement("span");
            name.className = "station-name";
            name.textContent = station.name;
            const genre = document.createElement("span");
            genre.className = "station-genre";
            genre.textContent = station.genre || "Без жанра";
            info.append(name, genre);

            const marker = document.createElement("span");
            marker.className = "station-marker";
            marker.textContent = "›";
            marker.setAttribute("aria-hidden", "true");

            row.append(icon, info, marker);
            row.addEventListener("click", () => {
                selectStation(index);
                playCurrent();
            });
            group.appendChild(row);
        }

        collection.appendChild(group);
    }

    if (selectedGenre !== null) {
        // Избранные станции этого жанра тоже отображаются, но первыми.
        addGroup(selectedGenre, [...favorites, ...(groups.get(selectedGenre) || [])]);
    } else {
        addGroup("★ Избранное", favorites);
        for (const [genre, entries] of groups) addGroup(genre, entries);
    }

    const visibleCount = collectionQueue.length;
    stationCount.textContent = `${visibleCount} из ${stations.length}`;
    updatePlayButton();

    if (visibleCount === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = stations.length === 0
            ? "Добавь первую радиостанцию ниже."
            : "Нет станций по выбранным условиям.";
        collection.appendChild(empty);
    }
}

// Скрытый select сохраняет прежнюю логику выбора станции.
function renderStations() {
    const selected = stationList.value;
    stationList.innerHTML = "";

    stations.forEach((station, index) => {
        const option = document.createElement("option");
        option.value = index;
        option.textContent = station.name;
        stationList.appendChild(option);
    });

    if (selected !== "" && Number(selected) < stations.length) {
        stationList.value = selected;
    }

    renderGenreFilters();
    renderCollection();
    updatePlayerDisplay();
}

// В обоих режимах используется один и тот же audio и один набор кнопок.
const panel = document.getElementById("player-panel");
const dock = panel.parentElement;
const library = document.querySelector("main");
const expandPlayer = document.getElementById("expand-player");
const collapsePlayer = document.getElementById("collapse-player");
const moreActions = document.getElementById("more-actions");
const stationMenu = document.getElementById("station-menu");
const showQueue = document.getElementById("show-queue");
const closeQueue = document.getElementById("close-queue");
const sheet = document.getElementById("queue-sheet");
const queueList = document.getElementById("queue-list");
const nextName = document.getElementById("next-name");
let renderedQueue = null;
let highlighted = null;
let libraryScroll = 0;

// Шкала декоративная, у прямого эфира нет позиции перемотки.
const ticks = document.getElementById("ticks");
for (let i = 1; i < 64; i++) {
    const tick = document.createElementNS("http://www.w3.org/2000/svg", "path");
    tick.setAttribute("d", "M200 34v13");
    tick.setAttribute("transform", "rotate(" + (i * 360 / 64) + " 200 200)");
    ticks.appendChild(tick);
}

function setMenu(open, focus = true) {
    stationMenu.hidden = !open;
    moreActions.setAttribute("aria-expanded", String(open));
    if (focus) {
        const target = open ? stationMenu.querySelector("button:not([hidden])") : moreActions;
        target.focus({ preventScroll: true });
    }
}

function setExpanded(open) {
    if (open === panel.classList.contains("expanded")) return;
    if (open) {
        libraryScroll = window.scrollY;
        dock.style.height = dock.offsetHeight + "px";
        panel.setAttribute("aria-modal", "true");
    } else {
        setSheet(false, false);
        dock.style.height = "";
        panel.removeAttribute("aria-modal");
    }
    library.inert = open;
    document.documentElement.classList.toggle("player-open", open);
    panel.classList.toggle("expanded", open);
    panel.setAttribute("role", open ? "dialog" : "group");
    (open ? collapsePlayer : expandPlayer).focus({ preventScroll: true });
    if (open) {
        panel.scrollTop = 0;
        updateQueueDisplay();
    } else {
        window.scrollTo(0, libraryScroll);
    }
}

function setSheet(open, focus = true) {
    sheet.hidden = !open;
    showQueue.setAttribute("aria-expanded", String(open));
    panel.classList.toggle("with-queue", open);
    if (open) updateQueueDisplay(true);
    if (focus) (open ? closeQueue : showQueue).focus({ preventScroll: true });
}

function updateQueueDisplay(reveal = false) {
    if (!panel.classList.contains("expanded")) return;
    const queue = navigationQueue();
    const next = neighborStation(1);
    nextName.textContent = next?.name || "";
    nextName.parentElement.hidden = !next;

    if (sheet.hidden) return;
    // Состояния паузы и подключения не должны сбрасывать прокрутку списка.
    if (renderedQueue !== queue) {
        const hadFocus = queueList.contains(document.activeElement);
        const rows = document.createDocumentFragment();
        queue.forEach((station, index) => {
            const row = document.createElement("button");
            row.type = "button";
            row.dataset.position = index;
            const number = document.createElement("span");
            number.className = "queue-number";
            number.setAttribute("aria-hidden", "true");
            number.textContent = String(index + 1).padStart(2, "0");
            const name = document.createElement("span");
            name.textContent = station.name;
            row.append(number, name);
            rows.appendChild(row);
        });
        if (!queue.length) {
            const empty = document.createElement("p");
            empty.textContent = "Список пуст. Сверни плеер и измени фильтры.";
            rows.appendChild(empty);
        }
        queueList.replaceChildren(rows);
        if (hadFocus) closeQueue.focus({ preventScroll: true });
        queueList.scrollTop = 0;
        renderedQueue = queue;
        highlighted = null;
    }
    const url = selectedStation()?.url;
    const index = queue.findIndex(item => item.url === url);
    const current = queueList.children[index] || null;
    if (current !== highlighted) {
        highlighted?.removeAttribute("aria-current");
        highlighted?.querySelector(".wave")?.remove();
        highlighted = current;
        if (current) {
            current.setAttribute("aria-current", "true");
            current.prepend(panel.querySelector(".station-face .wave").cloneNode(true));
            reveal = true;
        }
    }
    if (reveal && current) {
        queueList.scrollTop = Math.max(0, current.offsetTop - (queueList.clientHeight - current.offsetHeight) / 2);
    }
}

queueList.addEventListener("click", event => {
    const row = event.target.closest("button[data-position]");
    if (row) playQueueStation(navigationQueue()[Number(row.dataset.position)]);
});
showQueue.addEventListener("click", () => setSheet(true));
closeQueue.addEventListener("click", () => setSheet(false));
moreActions.addEventListener("click", () => setMenu(stationMenu.hidden));
stationMenu.addEventListener("click", event => {
    if (event.target.closest("button")) setMenu(false);
}, true);
document.addEventListener("click", event => {
    if (stationMenu.hidden || event.target.closest("#station-menu, #more-actions")) return;
    setMenu(false, false);
    // Первое нажатие на свободное место закрывает открытое меню.
    if (panel.contains(event.target) && !event.target.closest("button, label, input")) {
        event.stopPropagation();
    }
}, true);
document.addEventListener("focusin", event => {
    if (!stationMenu.hidden && !event.target.closest(".station-tools")) setMenu(false, false);
});

// Всплытие клика позволяет обрабатывать и текст, и свободные места.
// closest учитывает нажатия на вложенные SVG-иконки внутри кнопок.
panel.addEventListener("click", event => {
    if (panel.classList.contains("expanded")) return;
    if (!event.target.closest("button, input, label, #station-menu")) setExpanded(true);
});
expandPlayer.addEventListener("click", () => setExpanded(true));
collapsePlayer.addEventListener("click", () => setExpanded(false));
document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!stationMenu.hidden) setMenu(false);
    else if (!sheet.hidden) setSheet(false);
    else if (panel.classList.contains("expanded")) setExpanded(false);
    else return;
    event.preventDefault();
});

// Отображение информации о текущей станции
function updatePlayerDisplay() {
    const station = selectedStation();
    nowPlaying.textContent = station ? station.name : "Пока ничего не играет";
    playingGenre.textContent = station?.genre || "";
    nowPlaying.title = station?.name || "";
    nowPlaying.classList.toggle("long-name", nowPlaying.textContent.length > 16);
    moreActions.disabled = !station;
    if (!stationMenu.hidden) setMenu(false, false);
    favoriteButton.title = station?.favorite ? "Убрать из избранного" : "Добавить в избранное";
    favoriteButton.setAttribute("aria-pressed", String(Boolean(station?.favorite)));
    for (const id of ["edit-station", "delete-station", "favorite-station", "set-genre"]) {
        const button = document.getElementById(id);
        button.hidden = Boolean(previewStation);
        button.disabled = !station || Boolean(previewStation);
    }
    document.getElementById("save-preview-station").hidden = !previewStation;
    if (!station) {
        if (panel.classList.contains("expanded")) collapsePlayer.focus({ preventScroll: true });
        playerStatus.title = "";
        playerStatus.textContent = "Нет станций";
    }
    updatePlayButton();
    updateCatalogRows();
}

// В каталоге очередь содержит все результаты, включая следующие страницы.
function navigationQueue() {
    return catalogView.hidden ? collectionQueue : catalogMatches;
}

function canSwitchStation() {
    const queue = navigationQueue();
    return queue.length > 1 || (queue.length === 1 && queue[0].url !== selectedStation()?.url);
}

function updatePlayButton() {
    playToggle.disabled = !selectedStation();
    previousStationButton.disabled = !canSwitchStation();
    nextStationButton.disabled = !canSwitchStation();
    // Пока ожидаем сеть или повторную попытку, кнопка тоже отменяет воспроизведение.
    const wantsToPlay = Boolean(selectedStation()) && playbackRequested;
    playToggle.dataset.playing = String(wantsToPlay);
    playToggle.setAttribute("aria-label", wantsToPlay ? "Пауза" : "Воспроизвести");
    updateQueueDisplay();
    syncMediaSession();
}

function setPlaybackState(state, message) {
    playbackState = state;
    panel.dataset.state = state;
    const brief = {
        playing: "В эфире", idle: "Готово", interrupted: "Эфир прерван",
        retry: "Повторяем…", offline: "Нет сети", failed: "Нажми ▶"
    };
    playerStatus.title = message;
    playerStatus.textContent = brief[state] || message;
    updatePlayButton();
}

function clearPlaybackTimers() {
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (watchdogTimer !== null) clearTimeout(watchdogTimer);
    retryTimer = null;
    watchdogTimer = null;
}

// Остановка отменяет даже отложенные попытки и старые Promise.
function stopPlayback(message = "На паузе", state = "paused") {
    elementPauseTime = null;
    playbackRequested = false;
    playbackAttempt++;
    clearPlaybackTimers();
    retryCount = 0;
    healthySince = null;
    setPlaybackState(state, message);
    player.pause();
}

// Не запускаем эфир по таймеру после произвольной внешней паузы.
// Только Audio Session может подтвердить временное прерывание.
function holdForInterruption() {
    if (audioSession?.state !== "interrupted") return false;
    if (playbackState === "interrupted") return true;
    playbackAttempt++;
    clearPlaybackTimers();
    healthySince = null;
    setPlaybackState("interrupted", "Эфир прерван системой");
    return true;
}

function syncAudioSession() {
    // Событие pause у audio может немного опередить statechange.
    // Для явных команд пользователя это окно не используется.
    if (playbackState === "external-paused" && elementPauseTime !== null &&
        audioSession.state === "interrupted" && performance.now() - elementPauseTime < 500) {
        playbackRequested = true;
        elementPauseTime = null;
    }
    if (!playbackRequested || holdForInterruption() || playbackState !== "interrupted") return;

    // Если браузер уже возобновил эфир, сохраняем его подключение.
    if (player.paused || player.error || player.ended) {
        connectStream();
    } else if (player.readyState >= 3) {
        healthySince = Date.now();
        setPlaybackState("playing", "В прямом эфире");
    } else {
        onBuffering();
    }
}

function setupAudioSession() {
    if (!audioSession?.addEventListener) return;
    try {
        audioSession.type = "playback";
    } catch {
        // Некоторые браузеры сами выбирают режим сеанса.
    }
    audioSession.addEventListener("statechange", syncAudioSession);
    window.addEventListener("pageshow", syncAudioSession);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) syncAudioSession();
    });
}

function handleExternalPause() {
    if (playbackRequested && holdForInterruption()) return;
    stopPlayback("На паузе", "external-paused");
}

function waitForNetwork() {
    if (!playbackRequested) return;
    playbackAttempt++;
    clearPlaybackTimers();
    if (healthySince !== null && Date.now() - healthySince >= STABLE_PLAYBACK_MS) {
        retryCount = 0;
    }
    healthySince = null;
    setPlaybackState("offline", "Нет интернета. Ждём восстановления связи…");
    player.pause();
}

// Выбор другой станции отменяет любые попытки подключения к старой.
function selectStation(index) {
    const station = stations[index];
    if (!station) return;

    previewStation = null;
    stationList.value = index;
    selectStream(station);
}

function selectStream(station) {
    if (player.getAttribute("src") !== station.url) {
        stopPlayback("Готово к воспроизведению", "idle");
        player.src = station.url;
    }

    updatePlayerDisplay();
    for (const row of collection.querySelectorAll(".station-row")) {
        row.setAttribute("aria-current", String(!previewStation && row.dataset.index === stationList.value));
    }
}

// Системные кнопки используют те же функции, что и интерфейс приложения.
function setMediaAction(action, handler) {
    if (!mediaSession || typeof mediaSession.setActionHandler !== "function") return;
    try {
        mediaSession.setActionHandler(action, handler);
    } catch {
        // Браузер может поддерживать API, но не отдельную команду.
    }
}

// При смене фильтра текущий эфир может оказаться вне новой очереди.
function neighborStation(direction) {
    if (!canSwitchStation()) return null;
    const queue = navigationQueue();
    const currentUrl = selectedStation()?.url;
    const current = queue.findIndex(item => item.url === currentUrl);
    const next = current < 0
        ? (direction > 0 ? 0 : queue.length - 1)
        : (current + direction + queue.length) % queue.length;
    return queue[next];
}

function switchStation(direction) {
    playQueueStation(neighborStation(direction));
}

function playQueueStation(station) {
    if (!station) return;
    if (catalogView.hidden) {
        // Скрытый список по-прежнему использует индекс в исходной коллекции.
        selectStation(stations.indexOf(station));
        playCurrent();
    } else {
        playCatalogStation(station);
    }
}

function setupMediaSession() {
    setMediaAction("play", () => playCurrent());
    setMediaAction("pause", handleExternalPause);
    setMediaAction("stop", () => stopPlayback());

    // Интернет-радио — прямой эфир, поэтому не добавляем перемотку аудио.
    for (const action of ["seekbackward", "seekforward", "seekto"]) {
        setMediaAction(action, null);
    }
}

// Синхронизация названия, жанра, обложки и доступных системных кнопок.
function syncMediaSession() {
    if (!mediaSession) return;

    const station = selectedStation();

    // Не захватываем системный плеер просто при открытии страницы.
    if (!mediaSessionActive && !playbackRequested) return;
    if (playbackRequested) mediaSessionActive = true;

    const canNavigate = canSwitchStation();
    if (canNavigate !== mediaNavigationEnabled) {
        setMediaAction("previoustrack", canNavigate ? () => switchStation(-1) : null);
        setMediaAction("nexttrack", canNavigate ? () => switchStation(1) : null);
        mediaNavigationEnabled = canNavigate;
    }

    const key = station ? JSON.stringify([station.name, station.genre || "", station.url]) : null;
    if (key !== mediaMetadataKey) {
        try {
            if (!station) {
                mediaSession.metadata = null;
            } else if (typeof MediaMetadata !== "undefined") {
                mediaSession.metadata = new MediaMetadata({
                    title: station.name,
                    artist: station.genre || "Интернет-радио",
                    album: "My Radio",
                    artwork: [{
                        src: new URL("radio-icon.png", document.baseURI).href,
                        sizes: "512x512",
                        type: "image/png"
                    }]
                });
            }
            mediaMetadataKey = key;
        } catch {
            // Ошибка метаданных не влияет на воспроизведение.
        }
    }

    // Во время переподключения оставляем системную паузу доступной:
    // пользователь всё ещё намерен слушать эфир и может отменить попытки.
    const state = !station ? "none" : playbackRequested ? "playing" : "paused";
    if (mediaPlaybackState !== state) {
        try {
            mediaSession.playbackState = state;
            mediaPlaybackState = state;
        } catch {
            // Некоторые браузеры ограничивают запись playbackState.
        }
    }

    if (!station) mediaSessionActive = false;
}

// Таймер обнаруживает зависшее подключение или продолжительную буферизацию.
function armWatchdog() {
    if (!playbackRequested || watchdogTimer !== null || retryTimer !== null) return;
    const attempt = playbackAttempt;
    watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        if (playbackRequested && attempt === playbackAttempt) {
            scheduleReconnect();
        }
    }, WATCHDOG_MS);
}

function scheduleReconnect(immediately = false) {
    if (!playbackRequested || !selectedStation() || retryTimer !== null) return;
    if (holdForInterruption()) return;
    if (navigator.onLine === false) {
        waitForNetwork();
        return;
    }

    if (healthySince !== null && Date.now() - healthySince >= STABLE_PLAYBACK_MS) {
        retryCount = 0;
    }
    healthySince = null;

    if (retryCount >= RETRY_DELAYS.length) {
        stopPlayback("Связь не восстановилась. Нажми Play для новой попытки.", "failed");
        return;
    }

    const delay = immediately ? 0 : RETRY_DELAYS[retryCount];
    retryCount++;
    playbackAttempt++;
    clearPlaybackTimers();
    setPlaybackState("retry", delay
        ? `Переподключение через ${delay / 1000} сек. (${retryCount}/${RETRY_DELAYS.length})`
        : "Интернет восстановлен. Подключаемся…");

    // Сначала назначаем таймер, затем останавливаем зависший поток.
    retryTimer = setTimeout(() => {
        retryTimer = null;
        connectStream(true);
    }, delay);
    player.pause();
}

async function connectStream(reload = false) {
    const station = selectedStation();
    if (!station || !playbackRequested) return;
    if (holdForInterruption()) return;
    if (navigator.onLine === false) {
        waitForNetwork();
        return;
    }

    clearPlaybackTimers();
    const attempt = ++playbackAttempt;
    healthySince = null;
    setPlaybackState("connecting", retryCount ? "Восстанавливаем эфир…" : "Подключение…");

    if (reload || player.error || player.ended) {
        player.src = station.url;
        player.load();
    }

    armWatchdog();
    try {
        await player.play();
    } catch (error) {
        if (!playbackRequested || attempt !== playbackAttempt) return;

        // Браузер может потребовать нового нажатия пользователя (например, iOS).
        if (error.name === "NotAllowedError") {
            stopPlayback("Нажми Play, чтобы продолжить.", "failed");
            return;
        }
        if (error.name !== "AbortError") scheduleReconnect();
        // AbortError без смены источника обработает сторожевой таймер.
    }
}

// Воспроизведение начинается только после явного действия пользователя.
function playCurrent() {
    if (!selectedStation() || playbackRequested) return;
    const reload = playbackState === "failed" || Boolean(player.error) || player.ended;
    playbackRequested = true;
    retryCount = 0;
    connectStream(reload);
}

previousStationButton.addEventListener("click", () => switchStation(-1));
nextStationButton.addEventListener("click", () => switchStation(1));

playToggle.addEventListener("click", () => {
    if (playbackRequested) stopPlayback();
    else playCurrent();
});

player.addEventListener("play", () => {
    // В некоторых браузерах сам плеер возобновляет звук после системной паузы.
    if (playbackState === "external-paused" && !player.paused && selectedStation()) {
        playbackRequested = true;
        elementPauseTime = null;
        setPlaybackState("connecting", "Возобновляем эфир…");
    }
    if (!playbackRequested) {
        player.pause();
        return;
    }
    if (playbackState === "retry" || playbackState === "offline" || playbackState === "interrupted") return;
    if (playbackState !== "playing") armWatchdog();
    updatePlayButton();
});

player.addEventListener("playing", () => {
    if (!playbackRequested) {
        player.pause();
        return;
    }
    if (playbackState === "retry" || playbackState === "offline" || playbackState === "interrupted") return;
    clearPlaybackTimers();
    if (healthySince === null) healthySince = Date.now();
    setPlaybackState("playing", "В прямом эфире");
});

function onBuffering() {
    if (!playbackRequested || playbackState === "retry" || playbackState === "offline") return;
    if (holdForInterruption()) return;
    setPlaybackState("buffering", "Буферизация…");
    armWatchdog();
}
player.addEventListener("waiting", onBuffering);
player.addEventListener("stalled", () => {
    // stalled может возникать, пока в буфере ещё достаточно данных.
    if (player.readyState < 3 || player.paused) onBuffering();
});

player.addEventListener("pause", () => {
    if (playbackRequested && player.paused && ["playing", "buffering"].includes(playbackState)) {
        if (navigator.onLine === false) waitForNetwork();
        else if (player.error || player.ended) scheduleReconnect();
        else if (!holdForInterruption()) {
            stopPlayback("На паузе", "external-paused");
            elementPauseTime = performance.now();
        }
    }
    updatePlayButton();
});

player.addEventListener("error", () => {
    if (playbackRequested && player.error) scheduleReconnect();
});
player.addEventListener("ended", () => {
    if (playbackRequested) scheduleReconnect();
});

window.addEventListener("offline", waitForNetwork);
window.addEventListener("online", () => {
    if (playbackRequested && playbackState === "offline") {
        scheduleReconnect(true);
    }
});

document.getElementById("volume").addEventListener("input", (event) => {
    player.volume = Number(event.target.value);
});

stationSearch.addEventListener("input", renderCollection);
function setFilter(value, genre = null) {
    favoritesOnly = value;
    selectedGenre = genre;
    updateFilterButtons();
    renderCollection();
}
filterAll.addEventListener("click", () => setFilter(false));
filterFavorites.addEventListener("click", () => setFilter(true));

// Ручное добавление
form.addEventListener("submit", (event) => {
    event.preventDefault();

    const name = document.getElementById("station-name").value.trim();
    const url = normalizeUrl(
        document.getElementById("station-url").value.trim()
    );

    if (!name || !url) {
        alert("Укажи название и корректный URL.");
        return;
    }

    if (addStations([{ name, url }]).added === 0) {
        alert("Такая радиостанция уже есть.");
        return;
    }

    saveStations();
    renderStations();
    selectStation(stations.length - 1);

    form.reset();
});

// Импорт плейлиста
playlistFile.addEventListener("change", async () => {
    const file = playlistFile.files[0];

    if (!file) return;

    try {
        const text = await file.text();
        const imported = parsePlaylist(text);

        if (imported.length === 0) {
            throw new Error("В плейлисте нет подходящих станций.");
        }

        const wasEmpty = stations.length === 0;
        const result = addStations(imported, true);

        saveStations();
        renderStations();

        const previewIndex = previewStation ? stations.findIndex(item => item.url === previewStation.url) : -1;
        if (previewIndex >= 0) selectStation(previewIndex);
        else if (wasEmpty && !previewStation) selectStation(0);

        importStatus.textContent =
            `Добавлено: ${result.added}. ` +
            `Обновлено: ${result.updated}. ` +
            `Пропущено дубликатов: ${result.duplicates}.`;

    } catch (error) {
        importStatus.textContent = error.message;
    }

    playlistFile.value = "";
});

// Запуск приложения
async function initialize() {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (saved !== null) {
        stations = JSON.parse(saved);
    } else {
        const response = await fetch("stations.m3u");

        if (!response.ok) {
            throw new Error("Не удалось загрузить stations.m3u");
        }

        addStations(parsePlaylist(await response.text()));
        saveStations();
    }

    renderStations();

    if (stations.length > 0) {
        selectStation(0);
    }
}




document.getElementById("export-playlist")
    .addEventListener("click", () => {

        let playlist = "#EXTM3U\n";

        for (const station of stations) {
            const name = station.name.replace(/[\r\n]/g, " ");

            const metadata = {
                genre: station.genre || "",
                favorite: Boolean(station.favorite)
            };

            playlist += `#EXTINF:-1,${name}\n`;
            playlist += `#MYRADIO:${JSON.stringify(metadata)}\n`;
            playlist += `${station.url}\n`;
        }

        const blob = new Blob([playlist], {
            type: "text/plain;charset=utf-8"
        });

        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");
        link.href = url;
        link.download = "my-radio.m3u8";

        document.body.appendChild(link);
        link.click();
        link.remove();

        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });


document.getElementById("edit-station")
    .addEventListener("click", () => {

        const index = Number(stationList.value);
        const station = stations[index];

        if (!station) return;

        const name = prompt("Название станции:", station.name);

        if (name === null) return;

        const address = prompt("URL аудиопотока:", station.url);

        if (address === null) return;

        const url = normalizeUrl(address.trim());

        if (!name.trim() || !url) {
            alert("Проверь название и URL.");
            return;
        }

        if (stations.some((item, i) => i !== index && item.url === url)) {
            alert("Станция с таким URL уже существует.");
            return;
        }

        const urlChanged = station.url !== url;

        stations[index] = {
            ...station,
            name: name.trim(),
            url
        };

        saveStations();
        renderStations();

        if (urlChanged) selectStation(index);
    });


document.getElementById("delete-station")
    .addEventListener("click", () => {

        const index = Number(stationList.value);
        const station = stations[index];

        if (!station) return;

        if (!confirm(`Удалить станцию "${station.name}"?`)) {
            return;
        }

        stopPlayback("Готово к воспроизведению", "idle");

        const following = catalogView.hidden ? neighborStation(1) : null;
        stations.splice(index, 1);

        saveStations();
        renderStations();

        if (stations.length > 0) {
            selectStation(following ? stations.indexOf(following) : Math.min(index, stations.length - 1));
        } else {
            playbackAttempt++;
            player.removeAttribute("src");
            player.load();
            updatePlayerDisplay();
        }
    });


document.getElementById("favorite-station")
    .addEventListener("click", () => {

        const index = Number(stationList.value);
        const station = stations[index];

        if (!station) return;

        station.favorite = !station.favorite;

        saveStations();
        renderStations();
    });


document.getElementById("set-genre")
    .addEventListener("click", () => {

        const index = Number(stationList.value);
        const station = stations[index];

        if (!station) return;

        const genre = prompt(
            "Жанр радиостанции:",
            station.genre || ""
        );

        if (genre === null) return;

        station.genre = genre.trim();

        saveStations();
        renderStations();
    });

// Каталог загружается при первом посещении и остаётся отдельно от личной коллекции.
const collectionView = document.getElementById("collection-view");
const catalogView = document.getElementById("catalog-view");
const collectionTab = document.getElementById("show-collection");
const catalogTab = document.getElementById("show-catalog");
const catalogSearch = document.getElementById("catalog-search");
const catalogCountry = document.getElementById("catalog-country");
const catalogGenre = document.getElementById("catalog-genre");
const catalogResults = document.getElementById("catalog-results");
const catalogStatus = document.getElementById("catalog-status");
const catalogMore = document.getElementById("catalog-more");
const catalogRetry = document.getElementById("catalog-retry");
const catalogPageSize = 30;
const catalogNumber = new Intl.NumberFormat("ru");
const catalogCollator = new Intl.Collator("ru", { sensitivity: "base" });
const countryNames = typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["ru"], { type: "region", fallback: "none" })
    : null;
const countryAliases = {
    GB: "UK Англия",
    US: "USA США Америка"
};
let catalog = null;
let catalogMatches = [];
let loadingCatalog = false;
let catalogVisibleCount = catalogPageSize;

function catalogSearchText(text) {
    return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function setCatalogOptions(select, values) {
    for (const [value, label] of [...values].sort((a, b) => catalogCollator.compare(a[1], b[1]))) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
    }
}

async function loadCatalog() {
    if (catalog || loadingCatalog) return;
    loadingCatalog = true;
    catalogRetry.hidden = true;
    catalogStatus.textContent = "Загружаем каталог…";
    try {
        await collectionReady;
        const response = await fetch("catalog.json?v=071");
        if (!response.ok) throw new Error("Ошибка загрузки каталога");
        const data = await response.json();
        if (!Array.isArray(data.stations)) throw new Error("Некорректный каталог");

        const entries = data.stations.flatMap(item => {
            if (!item || !["name", "url", "country", "countryCode", "genre"].every(
                key => typeof item[key] === "string" && item[key].trim()
            ) || !/^[A-Z]{2}$/.test(item.countryCode)) return [];
            const url = normalizeUrl(item.url);
            if (!url?.startsWith("https://")) return [];
            const countryLabel = countryNames?.of(item.countryCode) || item.country;
            return [{
                ...item, url, countryLabel,
                searchText: catalogSearchText([
                    item.name, countryLabel, item.country, countryAliases[item.countryCode], item.genre
                ].join(" "))
            }];
        });
        if (!entries.length) throw new Error("Пустой каталог");
        setCatalogOptions(catalogCountry, new Map(entries.map(item => [item.countryCode, item.countryLabel])));
        setCatalogOptions(catalogGenre, new Map(entries.map(item => [item.genre, item.genre])));
        catalog = entries;
        for (const control of [catalogSearch, catalogCountry, catalogGenre]) control.disabled = false;
        renderCatalog();
    } catch (error) {
        console.error(error);
        catalogStatus.textContent = "Каталог не загрузился.";
        catalogRetry.hidden = false;
    } finally {
        loadingCatalog = false;
    }
}

function showCatalog(show) {
    collectionView.hidden = show;
    catalogView.hidden = !show;
    collectionTab.setAttribute("aria-pressed", String(!show));
    catalogTab.setAttribute("aria-pressed", String(show));
    updatePlayButton();
    if (show) loadCatalog();
}

function playCatalogStation(station) {
    const index = stations.findIndex(item => item.url === station.url);
    if (index >= 0) {
        selectStation(index);
    } else {
        previewStation = station;
        selectStream(station);
    }
    playCurrent();
}

function saveCatalogStation(station) {
    if (!station) return;
    const entry = { name: station.name, url: station.url, genre: station.genre };
    if (!addStations([entry]).added) return;
    try {
        saveStations();
    } catch (error) {
        stations.pop();
        console.error(error);
        alert("Не удалось сохранить станцию в этом браузере.");
        return;
    }
    const selectSaved = !selectedStation() || previewStation?.url === entry.url;
    renderStations();
    if (selectSaved) selectStation(stations.length - 1);
}

function updateCatalogRows() {
    const saved = new Set(stations.map(station => station.url));
    const selectedUrl = selectedStation()?.url;
    for (const row of catalogResults.children) {
        const url = row.dataset.url;
        const play = row.firstElementChild;
        const save = row.lastElementChild;
        const isSaved = saved.has(url);
        play.setAttribute("aria-current", String(url === selectedUrl));
        save.textContent = isSaved ? "✓" : "+";
        save.setAttribute("aria-disabled", String(isSaved));
        const label = isSaved ? "В коллекции" : "Добавить в мою коллекцию";
        save.setAttribute("aria-label", `${label}: ${row.dataset.name}`);
        save.title = label;
    }
}

function renderCatalog() {
    if (!catalog) return;
    const query = catalogSearchText(catalogSearch.value.trim()).split(/\s+/).filter(Boolean);
    const country = catalogCountry.value;
    const genre = catalogGenre.value;
    catalogMatches = catalog.filter(station => (!country || station.countryCode === country) &&
        (!genre || station.genre === genre) && query.every(word => station.searchText.includes(word)));
    const visible = catalogMatches.slice(0, catalogVisibleCount);
    const rows = document.createDocumentFragment();

    for (const station of visible) {
        const row = document.createElement("div");
        row.className = "catalog-row";
        row.dataset.url = station.url;
        row.dataset.name = station.name;

        const play = document.createElement("button");
        play.type = "button";
        play.className = "station-row catalog-play";
        play.setAttribute("aria-label", `Слушать ${station.name}, ${station.countryLabel}, ${station.genre}`);
        play.addEventListener("click", () => playCatalogStation(station));

        const marker = document.createElement("span");
        marker.className = "station-icon";
        marker.textContent = "▶";
        marker.setAttribute("aria-hidden", "true");
        const info = document.createElement("span");
        info.className = "station-text";
        const name = document.createElement("span");
        name.className = "station-name";
        name.textContent = station.name;
        const detail = document.createElement("span");
        detail.className = "station-genre";
        detail.textContent = `${station.countryLabel} · ${station.genre}`;
        info.append(name, detail);
        play.append(marker, info);

        const save = document.createElement("button");
        save.type = "button";
        save.className = "catalog-save";
        save.addEventListener("click", () => saveCatalogStation(station));
        row.append(play, save);
        rows.appendChild(row);
    }

    catalogResults.replaceChildren(rows);
    catalogResults.hidden = visible.length === 0;
    catalogMore.hidden = visible.length >= catalogMatches.length;
    catalogStatus.textContent = catalogMatches.length
        ? `${catalogNumber.format(visible.length)} из ${catalogNumber.format(catalogMatches.length)}`
        : "Нет станций по выбранным условиям.";
    updateCatalogRows();
    updatePlayButton();
}

collectionTab.addEventListener("click", () => showCatalog(false));
catalogTab.addEventListener("click", () => showCatalog(true));
catalogRetry.addEventListener("click", loadCatalog);
catalogSearch.addEventListener("input", resetCatalogResults);
catalogCountry.addEventListener("change", resetCatalogResults);
catalogGenre.addEventListener("change", resetCatalogResults);
catalogMore.addEventListener("click", () => {
    catalogVisibleCount += catalogPageSize;
    renderCatalog();
});
function resetCatalogResults() {
    catalogVisibleCount = catalogPageSize;
    renderCatalog();
}
document.getElementById("save-preview-station").addEventListener("click", () => saveCatalogStation(previewStation));

setupAudioSession();
setupMediaSession();

const collectionReady = initialize();
collectionReady.catch(error => {
    console.error(error);
    alert(error.message);
});
