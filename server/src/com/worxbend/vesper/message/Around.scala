package com.worxbend.vesper.message

/** One `around` window: the decorated page, plus whether rows exist beyond each edge. */
final case class Around[A](page: A, hasOlder: Boolean, hasNewer: Boolean)
