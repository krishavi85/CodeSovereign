package com.codesovereign.workoutlog

/** Trim an entered item; blank input is not an item. */
fun normalizeItem(raw: String): String? = raw.trim().ifEmpty { null }
