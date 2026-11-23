package com.codesovereign.expensetracker

import android.app.Application
import androidx.appcompat.app.AppCompatDelegate

class ExpenseTrackerApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Initialize theme based on system preference or default to DayNight
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM)
    }
}

