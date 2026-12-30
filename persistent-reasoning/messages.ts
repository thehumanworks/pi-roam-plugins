import { persistentPlugin } from "./plugin.ts";

export const messages = persistentPlugin.messages({
  en: {
    off: "Persistent",
    on: "Persistent · On",
    enable: "Use GPT-6.3 Astra with a local clock for up to 24 hours per turn. This can use more of your ChatGPT quota.",
    disable: "Turn off persistent reasoning. Stop a running turn first.",
    change: "Select the original ChatGPT account and Astra, or turn Persistent off.",
    dismiss: "Dismiss",
    starting: "Turning on Persistent…",
    refused: "Persistent couldn’t start. Your message wasn’t sent. Go back to the start screen to retry.",
    until: "Until",
    note: "Up to 24h per turn · uses ChatGPT quota",
  },
  de: {
    off: "Ausdauernd",
    on: "Ausdauernd · Ein",
    enable: "GPT-6.3 Astra mit lokaler Uhr für bis zu 24 Stunden pro Aufgabe verwenden. Dies kann mehr ChatGPT-Kontingent verbrauchen.",
    disable: "Ausdauerndes Arbeiten ausschalten. Eine laufende Aufgabe zuerst stoppen.",
    change: "Ursprüngliches ChatGPT-Konto und Astra auswählen oder ausdauerndes Arbeiten ausschalten.",
    dismiss: "Schließen",
    starting: "Ausdauerndes Arbeiten wird eingeschaltet…",
    refused: "Ausdauerndes Arbeiten konnte nicht starten. Die Nachricht wurde nicht gesendet. Auf der Startseite erneut versuchen.",
    until: "Bis",
    note: "Bis zu 24 Std. pro Aufgabe · nutzt ChatGPT-Kontingent",
  },
});
