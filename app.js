
const STORAGE_KEY = "my-radio-stations";

let stations = [];

const player = document.getElementById("player");
const stationList = document.getElementById("station-list");
const nowPlaying = document.getElementById("now-playing");
const form = document.getElementById("station-form");
const playlistFile = document.getElementById("playlist-file");
const importStatus = document.getElementById("import-status");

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

// Отображение списка


function renderStations() {
    const selected = stationList.value;

    stationList.innerHTML = "";

    const favorites = document.createElement("optgroup");
    favorites.label = "★ Избранное";

    const groups = new Map();

    stations.forEach((station, index) => {
        const option = document.createElement("option");

        option.value = index;
        option.textContent = station.name;

        if (station.favorite) {
            favorites.appendChild(option);
        } else {
            const genre = station.genre || "Без жанра";

            if (!groups.has(genre)) {
                const group = document.createElement("optgroup");
                group.label = genre;
                groups.set(genre, group);
            }

            groups.get(genre).appendChild(option);
        }
    });

    if (favorites.children.length > 0) {
        stationList.appendChild(favorites);
    }

    for (const group of groups.values()) {
        stationList.appendChild(group);
    }

    if (selected !== "" && Number(selected) < stations.length) {
        stationList.value = selected;
    }

    const isEmpty = stations.length === 0;

    for (const id of [
        "edit-station",
        "delete-station",
        "favorite-station",
        "set-genre"
    ]) {
        document.getElementById(id).disabled = isEmpty;
    }

    if (isEmpty) {
        nowPlaying.textContent = "Список радиостанций пуст";
    }
}

// Выбор радиостанции
function selectStation(index) {
    const station = stations[index];

    player.src = station.url;
    nowPlaying.textContent = station.name;
    stationList.value = index;
}

// Переключение станций
stationList.addEventListener("change", () => {
    selectStation(Number(stationList.value));
});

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

initialize().catch(error => {
    console.error(error);
    alert(error.message);
});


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

        player.pause();

        stations.splice(index, 1);

        saveStations();
        renderStations();

        if (stations.length > 0) {
            selectStation(Math.min(index, stations.length - 1));
        } else {
            player.removeAttribute("src");
            player.load();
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
