"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"

/**
 * Manual publishing is a method of the template's publish page now, so the step rail and header stay put.
 * Old links land here and continue there with the manual method selected.
 */
export default function ManualPublishRedirect() {
  const router = useRouter()
  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    query.set("method", "manual")
    router.replace(`/applications/publish?${query}`)
  }, [router])
  return null
}
