package com.worxbend.vesper.search

final case class SearchPage(hits: Vector[SearchHit], hasMore: Boolean)
