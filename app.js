
const STORAGE_KEY = "my-radio-stations";

let stations = [];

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
    let visibleCount = 0;

    stations.forEach((station, index) => {
        const genre = genreOf(station);
        if (favoritesOnly && !station.favorite) return;
        if (selectedGenre !== null && genre !== selectedGenre) return;
        if (query && !`${station.name} ${genre}`.toLowerCase().includes(query)) return;

        visibleCount++;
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
            const row = document.createElement("button");
            row.type = "button";
            row.className = "station-row";
            row.dataset.index = String(index);
            row.setAttribute("aria-current", String(stationList.value === String(index)));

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

    stationCount.textContent = `${visibleCount} из ${stations.length}`;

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

    const isEmpty = stations.length === 0;
    for (const id of [
        "edit-station", "delete-station", "favorite-station", "set-genre"
    ]) {
        document.getElementById(id).disabled = isEmpty;
    }

    updatePlayerDisplay();
    renderGenreFilters();
    renderCollection();
}

// Отображение информации о текущей станции
function updatePlayerDisplay() {
    const station = selectedStation();
    nowPlaying.textContent = station ? station.name : "Пока ничего не играет";
    playingGenre.textContent = station?.genre || "";
    favoriteButton.textContent = station?.favorite ? "★ Избранное" : "☆ Избранное";
    favoriteButton.setAttribute("aria-pressed", String(Boolean(station?.favorite)));
    if (!station) playerStatus.textContent = "Выбери станцию";
    updatePlayButton();
}

function canSwitchStation() {
    return Boolean(selectedStation()) && stations.length > 1;
}

function updatePlayButton() {
    playToggle.disabled = !selectedStation();
    previousStationButton.disabled = !canSwitchStation();
    nextStationButton.disabled = !canSwitchStation();
    // Пока ожидаем сеть или повторную попытку, кнопка тоже отменяет воспроизведение.
    const wantsToPlay = Boolean(selectedStation()) && playbackRequested;
    playToggle.querySelector("span").textContent = wantsToPlay ? "Ⅱ" : "▶";
    playToggle.setAttribute("aria-label", wantsToPlay ? "Пауза" : "Воспроизвести");
    syncMediaSession();
}

function setPlaybackState(state, message) {
    playbackState = state;
    playerStatus.textContent = message;
    updatePlayButton();
}

function clearPlaybackTimers() {
    if (retryTimer !== null) clearTimeout(retryTimer);
    if (watchdogTimer !== null) clearTimeout(watchdogTimer);
    retryTimer = null;
    watchdogTimer = null;
}

// Ручная остановка: отменяем даже отложенные попытки и старые Promise.
function stopPlayback(message = "На паузе", state = "paused") {
    playbackRequested = false;
    playbackAttempt++;
    clearPlaybackTimers();
    retryCount = 0;
    healthySince = null;
    setPlaybackState(state, message);
    player.pause();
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

    if (player.getAttribute("src") !== station.url) {
        stopPlayback("Готово к воспроизведению", "idle");
        player.src = station.url;
    }

    stationList.value = index;
    updatePlayerDisplay();

    for (const row of collection.querySelectorAll(".station-row")) {
        row.setAttribute("aria-current", String(row.dataset.index === String(index)));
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

// Обе пары кнопок переключают полную коллекцию, независимо от фильтров.
function switchStation(direction) {
    if (!canSwitchStation()) return;
    const current = Number(stationList.value);
    const next = (current + direction + stations.length) % stations.length;
    selectStation(next);
    playCurrent();
}

function setupMediaSession() {
    setMediaAction("play", () => playCurrent());
    setMediaAction("pause", () => stopPlayback());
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
    if (!playbackRequested) {
        player.pause();
        return;
    }
    if (playbackState === "retry" || playbackState === "offline") return;
    if (playbackState !== "playing") armWatchdog();
    updatePlayButton();
});

player.addEventListener("playing", () => {
    if (!playbackRequested) {
        player.pause();
        return;
    }
    if (playbackState === "retry" || playbackState === "offline") return;
    clearPlaybackTimers();
    if (healthySince === null) healthySince = Date.now();
    setPlaybackState("playing", "В прямом эфире");
});

function onBuffering() {
    if (!playbackRequested || playbackState === "retry" || playbackState === "offline") return;
    setPlaybackState("buffering", "Буферизация…");
    armWatchdog();
}
player.addEventListener("waiting", onBuffering);
player.addEventListener("stalled", () => {
    // stalled может возникать, пока в буфере ещё достаточно данных.
    if (player.readyState < 3 || player.paused) onBuffering();
});

player.addEventListener("pause", () => {
    if (playbackRequested && playbackState === "playing" && player.paused) {
        // Пауза со стороны системы не должна неожиданно запускать музыку снова.
        if (navigator.onLine === false) waitForNetwork();
        else if (player.error || player.ended) scheduleReconnect();
        else stopPlayback();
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

        if (wasEmpty) selectStation(0);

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

        if (urlChanged) {
            selectStation(index);
        } else {
            nowPlaying.textContent = stations[index].name;
        }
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

        stations.splice(index, 1);

        saveStations();
        renderStations();

        if (stations.length > 0) {
            selectStation(Math.min(index, stations.length - 1));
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

setupMediaSession();

initialize().catch(error => {
    console.error(error);
    alert(error.message);
});
