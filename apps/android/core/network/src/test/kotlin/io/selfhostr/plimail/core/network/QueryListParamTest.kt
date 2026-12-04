package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** A query parameter that is one value or a list of them is generated as a list (`PrepareOpenApiSpec`). */
class QueryListParamTest {
    @Test
    fun `one value goes on the wire as a plain parameter`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(500, """{"error":"boom"}""")
            mock.api<ContactsApi>().contactsList(limit = listOf("500"))
            assertEquals("/api/contacts?limit=500", mock.server.takeRequest().path)
        }
    }

    @Test
    fun `a list repeats the parameter`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(500, """{"error":"boom"}""")
            mock.api<AddressBooksApi>().addressBooksSuggest(q = "ca", exclude = listOf("a@x.ch", "b@x.ch"))
            assertEquals("/api/address-books/suggest?q=ca&exclude=a%40x.ch&exclude=b%40x.ch", mock.server.takeRequest().path)
        }
    }
}
