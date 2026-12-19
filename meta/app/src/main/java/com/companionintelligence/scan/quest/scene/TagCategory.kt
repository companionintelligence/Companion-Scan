package com.companionintelligence.scan.quest.scene

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path

/** Presentation only. Object identities, detection filters and uploaded labels stay unchanged. */
internal enum class TagCategory(val rgb: Int) {
    TABLEWARE(0x49E3DD),
    FIXTURE(0x66BEFF),
    APPLIANCE(0xFF9474),
    FOOD(0xB5EA63),
    FURNITURE(0xCBACFF),
    ELECTRONICS(0xFF94D6),
    NATURE(0x5AE4A2),
    TRAVEL(0xFFE675),
    ITEM(0x99B8FF);

    // A 24-unit square. Keep the paths independent of the selected tint and texture resolution.
    private val icon by lazy { makePath() }

    private fun makePath() = Path().apply {
        when (this@TagCategory) {
            TABLEWARE -> {
                moveTo(3f, 5f); lineTo(16f, 5f); lineTo(16f, 13f)
                quadTo(16f, 17f, 12f, 17f); lineTo(7f, 17f)
                quadTo(3f, 17f, 3f, 13f); close()
                moveTo(16f, 7f); cubicTo(23f, 6f, 23f, 14f, 16f, 13f)
                moveTo(3f, 21f); lineTo(18f, 21f)
            }
            FIXTURE -> {
                moveTo(4f, 20f); lineTo(4f, 10f); lineTo(14f, 10f)
                quadTo(20f, 10f, 20f, 15f); lineTo(15f, 15f)
                lineTo(14f, 14f); lineTo(8f, 14f); lineTo(8f, 20f); close()
                moveTo(10f, 10f); lineTo(10f, 5f)
                moveTo(6f, 5f); lineTo(14f, 5f)
                moveTo(18f, 19f); lineTo(18f, 21f)
            }
            APPLIANCE -> {
                addRoundRect(3f, 3f, 21f, 21f, 2f, 2f, Path.Direction.CW)
                moveTo(3f, 9f); lineTo(21f, 9f)
                moveTo(7f, 6f); lineTo(7.2f, 6f)
                moveTo(12f, 6f); lineTo(12.2f, 6f)
                addRoundRect(7f, 13f, 17f, 17f, 1f, 1f, Path.Direction.CW)
            }
            FOOD -> {
                moveTo(12f, 8f)
                cubicTo(2f, 2f, 1f, 16f, 8f, 21f)
                quadTo(12f, 19f, 16f, 21f)
                cubicTo(23f, 16f, 22f, 2f, 12f, 8f)
                close()
                moveTo(12f, 8f); quadTo(12f, 4f, 16f, 3f)
            }
            FURNITURE -> {
                addRoundRect(4f, 12f, 20f, 17f, 2f, 2f, Path.Direction.CW)
                moveTo(6f, 12f); lineTo(6f, 6f); quadTo(6f, 3f, 9f, 3f)
                lineTo(15f, 3f); quadTo(18f, 3f, 18f, 6f); lineTo(18f, 12f)
                moveTo(6f, 17f); lineTo(6f, 21f)
                moveTo(18f, 17f); lineTo(18f, 21f)
            }
            ELECTRONICS -> {
                addRoundRect(3f, 4f, 21f, 16f, 2f, 2f, Path.Direction.CW)
                moveTo(12f, 16f); lineTo(12f, 21f)
                moveTo(7f, 21f); lineTo(17f, 21f)
            }
            NATURE -> {
                moveTo(6f, 18f)
                cubicTo(1f, 7f, 12f, 6f, 20f, 3f)
                cubicTo(20f, 13f, 19f, 21f, 6f, 18f)
                close()
                moveTo(3f, 21f); lineTo(14f, 10f)
            }
            TRAVEL -> {
                addRoundRect(3f, 10f, 21f, 18f, 2f, 2f, Path.Direction.CW)
                moveTo(5f, 10f); lineTo(7f, 4f); lineTo(17f, 4f); lineTo(19f, 10f)
                for (x in listOf(6f, 18f)) {
                    moveTo(x, 18f); lineTo(x, 21f)
                    moveTo(x, 14f); lineTo(x + if (x < 12f) 2f else -2f, 14f)
                }
            }
            ITEM -> {
                moveTo(12f, 3f); lineTo(21f, 7.5f); lineTo(21f, 16.5f)
                lineTo(12f, 21f); lineTo(3f, 16.5f); lineTo(3f, 7.5f); close()
                moveTo(3f, 7.5f); lineTo(12f, 12f); lineTo(21f, 7.5f)
                moveTo(12f, 12f); lineTo(12f, 21f)
            }
        }
    }

    fun drawIcon(canvas: Canvas, paint: Paint, cx: Float, cy: Float, size: Float) {
        if (!size.isFinite() || size <= 0f) return
        val style = paint.style
        val width = paint.strokeWidth
        val cap = paint.strokeCap
        val join = paint.strokeJoin
        val saved = canvas.save()
        try {
            canvas.translate(cx - size / 2f, cy - size / 2f)
            canvas.scale(size / 24f, size / 24f)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 2.3f
            paint.strokeCap = Paint.Cap.ROUND
            paint.strokeJoin = Paint.Join.ROUND
            canvas.drawPath(icon, paint)
        } finally {
            paint.style = style
            paint.strokeWidth = width
            paint.strokeCap = cap
            paint.strokeJoin = join
            canvas.restoreToCount(saved)
        }
    }
}

private val categoryNames = buildMap<String, TagCategory> {
    fun aliases(category: TagCategory, names: String) {
        for (name in names.split(',')) put(name, category)
    }
    aliases(TagCategory.TABLEWARE,
        "bottle,wine glass,cup,fork,knife,spoon,bowl,mug,glass,tumbler,plate,dish,cutlery,utensil,pot,pan," +
            "saucepan,skillet,teapot,pitcher,tray,jar,can,tin,canister,cutting board,dish rack")
    aliases(TagCategory.FIXTURE, "toilet,sink,faucet,tap,basin,drain,bathtub,tub,shower,plumbing")
    aliases(TagCategory.APPLIANCE,
        "microwave,oven,toaster,refrigerator,hair dryer,fridge,freezer,stove,cooktop,hob,range,range hood," +
            "dishwasher,dish washer,washer,dryer,kettle,blender,coffee maker,coffeemaker,coffee machine," +
            "espresso machine,mixer,air fryer,rice cooker,pressure cooker,food processor,juicer,grill,appliance")
    aliases(TagCategory.FOOD,
        "banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,doughnut,bread,fruit,vegetable," +
            "tomato,potato,lemon,onion,eggs,milk,food")
    aliases(TagCategory.FURNITURE,
        "bench,chair,couch,bed,dining table,table,sofa,stool,armchair,seat,desk,counter,countertop,island," +
            "worktop,cabinet,cupboard,drawer,shelf,shelves,bookshelf,bookcase,nightstand,dresser,pantry,furniture")
    aliases(TagCategory.ELECTRONICS,
        "TV,tv,television,laptop,mouse,remote,keyboard,phone,monitor,screen,display,computer,tablet,headset," +
            "camera,speaker,printer,charger,router,smartphone,lamp,light,lightswitch")
    aliases(TagCategory.NATURE, "bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,potted plant,plant,flower,flowers,tree,herbs")
    aliases(TagCategory.TRAVEL,
        "bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter," +
            "bike,scooter,van,vehicle")
    // The generic cube includes personal effects, sporting goods and decor. Match compounds
    // explicitly so "teddy bear" never inherits the animal icon.
    aliases(TagCategory.ITEM,
        "backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove," +
            "skateboard,surfboard,tennis racket,book,clock,vase,scissors,teddy bear,toothbrush,oven mitt,plant stand")
}

private val separators = Regex("[^\\p{L}\\p{N}]+")

/** Take the raw object name. Detector labels bypass normalization in the render loop. */
internal fun tagCategory(label: String): TagCategory {
    categoryNames[label]?.let { return it }
    val name = separators.replace(label.lowercase(), " ").trim().trimEnd { it.isDigit() || it == ' ' }
    categoryNames[name]?.let { return it }
    // Manual labels often include a colour, room or ordinal, e.g. "Blue coffee maker 2".
    val last = name.lastIndexOf(' ')
    if (last < 0) return TagCategory.ITEM
    val pair = name.substring(name.lastIndexOf(' ', last - 1) + 1)
    return categoryNames[pair] ?: categoryNames[name.substring(last + 1)] ?: TagCategory.ITEM
}
