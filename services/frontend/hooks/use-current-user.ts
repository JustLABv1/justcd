"use client"

import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import type { User } from "@/lib/types"

// One session request per page load; every caller shares it.
let pending: Promise<User | null> | null = null

function loadCurrentUser() {
  pending ??= api<{ user: User }>("/api/v1/auth/session")
    .then((session) => session.user)
    .catch(() => {
      pending = null
      return null
    })
  return pending
}

/** The signed-in user, or null while loading or when the session is unavailable. */
export function useCurrentUser() {
  const [user, setUser] = useState<User | null>(null)
  useEffect(() => {
    let active = true
    void loadCurrentUser().then((value) => { if (active) setUser(value) })
    return () => { active = false }
  }, [])
  return user
}
