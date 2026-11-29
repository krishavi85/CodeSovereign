package com.codesovereign.workoutlog

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ItemsTest {
    @Test fun trimsWhitespace() { assertEquals("verified", normalizeItem("  verified \n")) }
    @Test fun blankIsNotAnItem() { assertNull(normalizeItem("   ")) }
}
