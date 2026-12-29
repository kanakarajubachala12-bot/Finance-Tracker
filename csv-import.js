
/*
  SmartMoney CSV Import Utility
  - Reads common bank CSV files
  - Detects likely transaction columns
  - Normalises debit and credit values
  - Creates fingerprints to identify duplicate rows

  This file does not save transactions to Supabase.
  Transactions will be reviewed before saving.
*/

// Read CSV text, including quoted commas and escaped quotes.
export function parseCSV(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("The CSV file is empty.");
  }

  const cleanText = text.replace(/^\uFEFF/, "");
  const firstLine = cleanText.split(/\r?\n/)[0] || "";

  const delimiters = [",", ";", "\t"];
  const delimiter = delimiters.reduce((best, current) => {
    return countOutsideQuotes(firstLine, current) >
      countOutsideQuotes(firstLine, best)
      ? current
      : best;
  }, ",");

  const rows = [];
  let row = [];
  let cell = "";
  let insideQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const char = cleanText[i];
    const next = cleanText[i + 1];

    if (char === '"') {
      if (insideQuotes && next === '"') {
        cell += '"';
        i++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (char === delimiter && !insideQuotes) {
      row.push(cell.trim());
      cell = "";
    } else if (
      (char === "\n" || char === "\r") &&
      !insideQuotes
    ) {
      if (char === "\r" && next === "\n") i++;

      row.push(cell.trim());

      if (row.some(value => value !== "")) {
        rows.push(row);
      }

      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  if (insideQuotes) {
    throw new Error("The CSV contains an unfinished quoted field.");
  }

  row.push(cell.trim());

  if (row.some(value => value !== "")) {
    rows.push(row);
  }

  if (rows.length < 2) {
    throw new Error("The CSV must contain a header and transaction rows.");
  }

  const headers = rows[0].map((value, index) =>
    value || `Column ${index + 1}`
  );

  const data = rows.slice(1).map(values => {
    const record = {};

    headers.forEach((header, index) => {
      record[header] = values[index] ?? "";
    });

    return record;
  });

  return { headers, rows: data, delimiter };
}

function countOutsideQuotes(text, delimiter) {
  let insideQuotes = false;
  let count = 0;

  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (insideQuotes && text[i + 1] === '"') {
        i++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (text[i] === delimiter && !insideQuotes) {
      count++;
    }
  }

  return count;
}

// Identify likely column names from common bank statement formats.
export function detectColumns(headers) {
  const normalised = headers.map(header =>
    String(header).toLowerCase().replace(/[^a-z0-9]/g, "")
  );

  function findColumn(terms) {
    const index = normalised.findIndex(header =>
      terms.some(term => header.includes(term))
    );

    return index >= 0 ? headers[index] : "";
  }

  return {
    date: findColumn([
      "transactiondate",
      "valuedate",
      "date"
    ]),

    description: findColumn([
      "description",
      "narration",
      "particulars",
      "details",
      "remarks"
    ]),

    debit: findColumn([
      "debit",
      "withdrawal",
      "withdrawals",
      "dr"
    ]),

    credit: findColumn([
      "credit",
      "deposit",
      "deposits",
      "cr"
    ]),

    amount: findColumn([
      "transactionamount",
      "amount"
    ]),

    type: findColumn([
      "transactiontype",
      "type",
      "drcr"
    ]),

    reference: findColumn([
      "referencenumber",
      "reference",
      "chequeno",
      "utr"
    ])
  };
}

// Convert values such as ₹1,250.00 or (500.00) to numbers.
export function parseMoney(value) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }

  let text = String(value).trim();
  const isNegative = /^\(.*\)$/.test(text);

  text = text
    .replace(/[₹,$,\s]/g, "")
    .replace(/[()]/g, "")
    .replace(/[^\d.-]/g, "");

  const number = Number(text);

  if (!Number.isFinite(number)) {
    return 0;
  }

  return isNegative ? -Math.abs(number) : number;
}

// Convert common Indian date formats to YYYY-MM-DD.
export function normaliseDate(value) {
  if (!value) return "";

  const text = String(value).trim();

  let match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);

  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);

    if (day > 12 && month <= 12) {
      return validDate(year, month, day);
    }

    // Treat ambiguous slash dates as DD/MM/YYYY by default.
    return validDate(year, month, day);
  }

  match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);

  if (match) {
    return validDate(
      Number(match[1]),
      Number(match[2]),
      Number(match[3])
    );
  }

  return "";
}

function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return "";
  }

  return [
    year,
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0")
  ].join("-");
}

// Convert imported rows into a consistent review format.
export function normaliseRows(rows, mapping) {
  return rows.map((row, index) => {
    const date = normaliseDate(row[mapping.date]);
    const description = String(
      row[mapping.description] || ""
    ).trim();

    let debit = mapping.debit
      ? Math.abs(parseMoney(row[mapping.debit]))
      : 0;

    let credit = mapping.credit
      ? Math.abs(parseMoney(row[mapping.credit]))
      : 0;

    if (mapping.amount && !mapping.debit && !mapping.credit) {
      const amount = parseMoney(row[mapping.amount]);
      const type = String(row[mapping.type] || "").toLowerCase();

      if (type.includes("dr") || type.includes("debit")) {
        debit = Math.abs(amount);
      } else if (type.includes("cr") || type.includes("credit")) {
        credit = Math.abs(amount);
      } else if (amount < 0) {
        debit = Math.abs(amount);
      } else {
        credit = Math.abs(amount);
      }
    }

    const valid =
      Boolean(date) &&
      Boolean(description) &&
      (debit > 0 || credit > 0);

    return {
      rowNumber: index + 2,
      date,
      description,
      debit,
      credit,
      amount: credit > 0 ? credit : -debit,
      type: credit > 0 ? "income" : "expense",
      reference: String(
        row[mapping.reference] || ""
      ).trim(),
      valid,
      error: !date
        ? "Check transaction date"
        : !description
          ? "Missing description"
          : debit === 0 && credit === 0
            ? "Missing transaction amount"
            : ""
    };
  });
}

// Create a comparison key for duplicate detection.
export function transactionFingerprint(transaction) {
  return [
    transaction.date || "",
    String(transaction.description || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " "),
    Number(transaction.amount || 0).toFixed(2),
    transaction.reference || ""
  ].join("|");
}

// Mark duplicate transactions without saving them.
export function markDuplicates(importedRows, existingRows = []) {
  const existingKeys = new Set(
    existingRows.map(transactionFingerprint)
  );

  const seenInFile = new Set();

  return importedRows.map(transaction => {
    const key = transactionFingerprint(transaction);

    const duplicate =
      existingKeys.has(key) || seenInFile.has(key);

    seenInFile.add(key);

    return {
      ...transaction,
      duplicate
    };
  });
}
